/**
 * Real-estate fee rule versions (HANDOFF 3.6 A). A version is immutable (DB trigger); any change creates a new
 * version: `createFeeRuleVersion` (full content) or `deriveFeeRuleVersion` (copy-then-modify).
 * Contracts copy the version in force into contracts.fee_rule_snapshot (`buildFeeRuleSnapshot`).
 */
import { moneyToApi } from "@/lib/money";
import { writeAudit } from "../audit";
import { ApiError, notFound } from "../errors";
import { Prisma, type Db, type Role, type Tx } from "../db";
import { feeRuleCreateSchema, feeRuleContentSchema } from "./schemas";
import { loadPartyTypes, serializePartyType } from "./party-types";
import { assertEffectiveFromNotPast, checkSaleRulesConfigured, feeRuleWarnings, validateFeeRuleContent, type FeeRuleContent } from "./validate";

type Actor = { id: string; role: Role };
type DbLike = Db | Tx;

const include = {
  brackets: { orderBy: [{ propertyClass: "asc" }, { dealKind: "asc" }, { minAmount: "asc" }] },
  splitRules: { orderBy: [{ dealKind: "asc" }, { payerSide: "asc" }, { sort: "asc" }] },
} satisfies Prisma.FeeRuleVersionInclude;

export type FeeRuleVersionFull = Prisma.FeeRuleVersionGetPayload<{ include: typeof include }>;

/** Version in force at `at`: highest effectiveFrom ≤ at (ties → highest version number). */
export async function getFeeRuleVersionAt(db: DbLike, at = new Date()): Promise<FeeRuleVersionFull | null> {
  return db.feeRuleVersion.findFirst({ where: { effectiveFrom: { lte: at } }, orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }], include });
}

export async function getFeeRuleVersionByNumber(db: DbLike, version: number) {
  return db.feeRuleVersion.findUnique({ where: { version }, include });
}

/** DB row → content (bigint money), the input shape of createFeeRuleVersion. */
export function versionToContent(v: FeeRuleVersionFull): FeeRuleContent {
  return {
    brackets: v.brackets.map((b) => ({ propertyClass: b.propertyClass, dealKind: b.dealKind, minAmount: b.minAmount, maxAmount: b.maxAmount, rateBp: b.rateBp, capAmount: b.capAmount, note: b.note })),
    rentFormula: { monthlyMultiplier: v.rentMonthlyMultiplier, fallbackMultiplier: v.rentFallbackMultiplier, fallbackThreshold: v.rentFallbackThreshold },
    splits: v.splitRules.map((s) => ({ dealKind: s.dealKind, payerSide: s.payerSide, partyTypeId: s.partyTypeId, ratioBp: s.ratioBp })),
    incentive: { consultAmount: v.incentiveConsultAmount, minGuaranteeAmount: v.incentiveMinGuaranteeAmount, payConsultOnlyCases: v.incentivePayConsultOnlyCases, partyTypeId: v.incentivePartyTypeId },
    rounding: { mode: v.roundingMode, unit: v.roundingUnit },
    remainderPartyTypeId: v.remainderPartyTypeId,
  };
}

/** API / snapshot shape (money as safe integer numbers). */
export function serializeFeeRuleVersion(v: FeeRuleVersionFull) {
  return {
    id: v.id,
    version: v.version,
    effectiveFrom: v.effectiveFrom.toISOString(),
    changedBy: v.changedBy,
    reason: v.reason,
    createdAt: v.createdAt.toISOString(),
    brackets: v.brackets.map((b) => ({
      id: b.id, propertyClass: b.propertyClass, dealKind: b.dealKind, minAmount: moneyToApi(b.minAmount), maxAmount: moneyToApi(b.maxAmount),
      rateBp: b.rateBp, capAmount: moneyToApi(b.capAmount), note: b.note,
    })),
    rentFormula: { monthlyMultiplier: v.rentMonthlyMultiplier, fallbackMultiplier: v.rentFallbackMultiplier, fallbackThreshold: moneyToApi(v.rentFallbackThreshold) },
    splits: v.splitRules.map((s) => ({ dealKind: s.dealKind, payerSide: s.payerSide, partyTypeId: s.partyTypeId, ratioBp: s.ratioBp })),
    incentive: {
      consultAmount: moneyToApi(v.incentiveConsultAmount), minGuaranteeAmount: moneyToApi(v.incentiveMinGuaranteeAmount),
      payConsultOnlyCases: v.incentivePayConsultOnlyCases, partyTypeId: v.incentivePartyTypeId,
    },
    rounding: { mode: v.roundingMode, unit: v.roundingUnit },
    remainderPartyTypeId: v.remainderPartyTypeId,
    saleRules: checkSaleRulesConfigured({ splits: v.splitRules }),
    warnings: feeRuleWarnings(v.splitRules),
  };
}

export function serializeFeeRuleHeader(v: { id: string; version: number; effectiveFrom: Date; changedBy: string | null; reason: string; createdAt: Date }) {
  return { id: v.id, version: v.version, effectiveFrom: v.effectiveFrom.toISOString(), changedBy: v.changedBy, reason: v.reason, createdAt: v.createdAt.toISOString() };
}

/**
 * Full JSON copy of a version for contracts.fee_rule_snapshot: every rule + the referenced party types
 * (code, name, resolver at that moment), so later renames/deactivations never change a past contract.
 */
export async function buildFeeRuleSnapshot(db: DbLike, v: FeeRuleVersionFull) {
  const ids = new Set([v.incentivePartyTypeId, v.remainderPartyTypeId, ...v.splitRules.map((s) => s.partyTypeId)]);
  const parties = await db.partyType.findMany({ where: { id: { in: [...ids] } } });
  return {
    snapshotAt: new Date().toISOString(),
    ...serializeFeeRuleVersion(v),
    partyTypes: Object.fromEntries(parties.map((p) => [p.id, { code: p.code, nameKo: p.nameKo, resolver: p.resolver }])),
  };
}

export interface CreateVersionOpts {
  reason: string;
  /** default now; must be ≥ now − EFFECTIVE_FROM_PAST_TOLERANCE_MS (no retroactive versions) */
  effectiveFrom?: Date;
  ip?: string;
}

/** Validates and inserts a new immutable version (number = max + 1) with its brackets and split rules. */
export async function createFeeRuleVersion(db: Db, content: FeeRuleContent, actor: Actor, opts: CreateVersionOpts) {
  const reason = opts.reason.trim();
  if (!reason) throw new ApiError(400, "REASON_REQUIRED", "변경 사유를 입력하세요.");
  assertEffectiveFromNotPast(opts.effectiveFrom);
  const parties = await loadPartyTypes(db);
  const { warnings } = validateFeeRuleContent(content, parties);

  const created = await db.$transaction(
    async (tx) => {
      const prev = await tx.feeRuleVersion.findFirst({ orderBy: { version: "desc" }, select: { id: true, version: true } });
      return tx.feeRuleVersion.create({
        data: {
          version: (prev?.version ?? 0) + 1,
          effectiveFrom: opts.effectiveFrom ?? new Date(),
          changedBy: actor.id,
          reason,
          rentMonthlyMultiplier: content.rentFormula.monthlyMultiplier,
          rentFallbackMultiplier: content.rentFormula.fallbackMultiplier,
          rentFallbackThreshold: content.rentFormula.fallbackThreshold,
          incentiveConsultAmount: content.incentive.consultAmount,
          incentiveMinGuaranteeAmount: content.incentive.minGuaranteeAmount,
          incentivePayConsultOnlyCases: content.incentive.payConsultOnlyCases,
          incentivePartyTypeId: content.incentive.partyTypeId,
          roundingMode: content.rounding.mode,
          roundingUnit: content.rounding.unit,
          remainderPartyTypeId: content.remainderPartyTypeId,
          brackets: { create: content.brackets.map((b) => ({ propertyClass: b.propertyClass, dealKind: b.dealKind, minAmount: b.minAmount, maxAmount: b.maxAmount, rateBp: b.rateBp, capAmount: b.capAmount, note: b.note })) },
          splitRules: { create: content.splits.map((s, i) => ({ dealKind: s.dealKind, payerSide: s.payerSide, partyTypeId: s.partyTypeId, ratioBp: s.ratioBp, sort: i })) },
        },
        include,
      });
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
  const out = serializeFeeRuleVersion(created);
  const prevVersion = created.version > 1 ? await getFeeRuleVersionByNumber(db, created.version - 1) : null;
  await writeAudit(db, {
    actor, action: "feeRules.version.create", targetType: "fee_rule_version", targetId: created.id,
    before: prevVersion ? serializeFeeRuleVersion(prevVersion) : null, after: out, ip: opts.ip,
  });
  return { ...out, warnings: [...new Set([...out.warnings, ...warnings])] };
}

/** Copy-then-modify: starts from version `from` (default: current), applies `modify`, saves as a new version. */
export async function deriveFeeRuleVersion(
  db: Db,
  modify: (c: FeeRuleContent) => FeeRuleContent,
  actor: Actor,
  opts: CreateVersionOpts & { from?: number },
) {
  const base = opts.from != null ? await getFeeRuleVersionByNumber(db, opts.from) : await getFeeRuleVersionAt(db);
  if (!base) throw notFound("기준 버전을 찾을 수 없습니다.");
  const next = modify(structuredClone(versionToContent(base)));
  // re-validate the shape (types are not enough: modify() may produce floats / negatives)
  feeRuleContentSchema.parse(JSON.parse(JSON.stringify(next, (_k, v) => (typeof v === "bigint" ? v.toString() : v))));
  return createFeeRuleVersion(db, next, actor, opts);
}

/** POST /api/admin/fee-rules body → new version. */
export async function createFeeRuleVersionFromBody(db: Db, body: unknown, actor: Actor, ip?: string) {
  const b = feeRuleCreateSchema.parse(body);
  const { reason, effectiveFrom, ...content } = b;
  return createFeeRuleVersion(db, content, actor, { reason, effectiveFrom: effectiveFrom ? new Date(effectiveFrom) : undefined, ip });
}

export async function feeRulesOverview(db: Db) {
  const [current, versions, partyTypes] = await Promise.all([
    getFeeRuleVersionAt(db),
    db.feeRuleVersion.findMany({ orderBy: { version: "desc" }, select: { id: true, version: true, effectiveFrom: true, changedBy: true, reason: true, createdAt: true } }),
    db.partyType.findMany({ orderBy: [{ sort: "asc" }, { code: "asc" }] }),
  ]);
  return {
    current: current ? serializeFeeRuleVersion(current) : null,
    versions: versions.map(serializeFeeRuleHeader),
    partyTypes: partyTypes.map(serializePartyType),
  };
}
