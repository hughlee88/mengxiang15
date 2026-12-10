/**
 * Real-estate fee rule versions (HANDOFF 3.6 A). There is no separate QR-store incentive rule (consult advance /
 * minimum guarantee removed 2026-12-01): the store's share is its row in the split rules, like every other party. A version is immutable (DB trigger); any change creates a new
 * version: `createFeeRuleVersion` (full content) or `deriveFeeRuleVersion` (copy-then-modify).
 * Contracts copy the version in force into contracts.fee_rule_snapshot (`buildFeeRuleSnapshot`).
 *
 * Drafts (owner decision 2026-12-10): a version may be created as DRAFT (`draft: true`, or by migration). A draft is
 * never in force (effectiveFrom null) and no contract can use it (DB trigger). An ADMIN activates it once
 * (`activateFeeRuleVersion`: reason required, effectiveFrom now or later) — the only update a version row allows. A
 * draft cannot be activated when another version was created after it (its copied rules may be outdated →
 * 409 DRAFT_OUTDATED: make a new draft from the version in force instead).
 */
import { moneyToApi } from "@/lib/money";
import { writeAudit } from "../audit";
import { ApiError, notFound } from "../errors";
import { Prisma, type Db, type Role, type Tx } from "../db";
import { feeRuleActivateSchema, feeRuleCreateSchema, feeRuleContentSchema, feeRuleDeriveSchema } from "./schemas";
import { loadPartyTypes, serializePartyType } from "./party-types";
import { assertEffectiveFromNotPast, checkSaleRulesConfigured, feeRuleWarnings, validateFeeRuleContent, type FeeRuleContent } from "./validate";

type Actor = { id: string; role: Role };
type DbLike = Db | Tx;

const include = {
  brackets: { orderBy: [{ propertyClass: "asc" }, { dealKind: "asc" }, { minAmount: "asc" }] },
  splitRules: { orderBy: [{ dealKind: "asc" }, { payerSide: "asc" }, { sort: "asc" }] },
} satisfies Prisma.FeeRuleVersionInclude;

export type FeeRuleVersionFull = Prisma.FeeRuleVersionGetPayload<{ include: typeof include }>;

/** Version in force at `at`: ACTIVE, highest effectiveFrom ≤ at (ties → highest version number). Drafts never. */
export async function getFeeRuleVersionAt(db: DbLike, at = new Date()): Promise<FeeRuleVersionFull | null> {
  return db.feeRuleVersion.findFirst({ where: { status: "ACTIVE", effectiveFrom: { lte: at } }, orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }], include });
}

export async function getFeeRuleVersionByNumber(db: DbLike, version: number) {
  return db.feeRuleVersion.findUnique({ where: { version }, include });
}

/** DB row → content (bigint money), the input shape of createFeeRuleVersion. */
export function versionToContent(v: FeeRuleVersionFull): FeeRuleContent {
  return {
    brackets: v.brackets.map((b) => ({ propertyClass: b.propertyClass, dealKind: b.dealKind, minAmount: b.minAmount, maxAmount: b.maxAmount, rateBp: b.rateBp, capAmount: b.capAmount, negotiable: b.negotiable, note: b.note })),
    rentFormula: { monthlyMultiplier: v.rentMonthlyMultiplier, fallbackMultiplier: v.rentFallbackMultiplier, fallbackThreshold: v.rentFallbackThreshold, annualRentDivisor: v.annualRentDivisor },
    splits: v.splitRules.map((s) => ({ dealKind: s.dealKind, payerSide: s.payerSide, partyTypeId: s.partyTypeId, ratioBp: s.ratioBp })),
    rounding: { mode: v.roundingMode, unit: v.roundingUnit },
    remainderPartyTypeId: v.remainderPartyTypeId,
    unresolvedShareTo: v.unresolvedShareTo,
    officetelMaxAreaM2: v.officetelMaxAreaM2,
    note: v.note,
  };
}

/** API / snapshot shape (money as safe integer numbers). */
export function serializeFeeRuleVersion(v: FeeRuleVersionFull) {
  return {
    id: v.id,
    version: v.version,
    /** DRAFT: not in force, effectiveFrom null until activated */
    status: v.status,
    effectiveFrom: v.effectiveFrom?.toISOString() ?? null,
    changedBy: v.changedBy,
    reason: v.reason,
    createdAt: v.createdAt.toISOString(),
    activatedAt: v.activatedAt?.toISOString() ?? null,
    activatedBy: v.activatedBy,
    brackets: v.brackets.map((b) => ({
      id: b.id, propertyClass: b.propertyClass, dealKind: b.dealKind, minAmount: moneyToApi(b.minAmount), maxAmount: moneyToApi(b.maxAmount),
      rateBp: b.rateBp, capAmount: moneyToApi(b.capAmount), negotiable: b.negotiable, note: b.note,
    })),
    rentFormula: {
      monthlyMultiplier: v.rentMonthlyMultiplier, fallbackMultiplier: v.rentFallbackMultiplier, fallbackThreshold: moneyToApi(v.rentFallbackThreshold),
      annualRentDivisor: v.annualRentDivisor,
    },
    officetelMaxAreaM2: v.officetelMaxAreaM2,
    note: v.note,
    splits: v.splitRules.map((s) => ({ dealKind: s.dealKind, payerSide: s.payerSide, partyTypeId: s.partyTypeId, ratioBp: s.ratioBp })),
    rounding: { mode: v.roundingMode, unit: v.roundingUnit },
    remainderPartyTypeId: v.remainderPartyTypeId,
    /** share of a party type without a resolvable payee: REMAINDER_PARTY (kept by the remainder party) | HOLD (UNRESOLVED) */
    unresolvedShareTo: v.unresolvedShareTo,
    saleRules: checkSaleRulesConfigured({ splits: v.splitRules }),
    warnings: feeRuleWarnings(v.splitRules),
  };
}

export function serializeFeeRuleHeader(v: { id: string; version: number; status: string; effectiveFrom: Date | null; changedBy: string | null; reason: string; createdAt: Date; activatedAt: Date | null }) {
  return {
    id: v.id, version: v.version, status: v.status, effectiveFrom: v.effectiveFrom?.toISOString() ?? null, changedBy: v.changedBy, reason: v.reason,
    createdAt: v.createdAt.toISOString(), activatedAt: v.activatedAt?.toISOString() ?? null,
  };
}

/**
 * Full JSON copy of a version for contracts.fee_rule_snapshot: every rule + the referenced party types
 * (code, name, resolver at that moment), so later renames/deactivations never change a past contract.
 */
export async function buildFeeRuleSnapshot(db: DbLike, v: FeeRuleVersionFull) {
  const ids = new Set([v.remainderPartyTypeId, ...v.splitRules.map((s) => s.partyTypeId)]);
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
  /** create as DRAFT (not in force until activated); effectiveFrom must not be given */
  draft?: boolean;
  ip?: string;
}

/** Validates and inserts a new immutable version (number = max + 1) with its brackets and split rules. */
export async function createFeeRuleVersion(db: Db, content: FeeRuleContent, actor: Actor, opts: CreateVersionOpts) {
  const reason = opts.reason.trim();
  if (!reason) throw new ApiError(400, "REASON_REQUIRED", "변경 사유를 입력하세요.");
  if (opts.draft && opts.effectiveFrom) throw new ApiError(400, "DRAFT_NO_EFFECTIVE_FROM", "초안에는 적용 시작일을 넣지 않습니다. 적용할 때 정합니다.");
  assertEffectiveFromNotPast(opts.effectiveFrom);
  const parties = await loadPartyTypes(db);
  const { warnings } = validateFeeRuleContent(content, parties);

  const created = await db.$transaction(
    async (tx) => {
      const prev = await tx.feeRuleVersion.findFirst({ orderBy: { version: "desc" }, select: { id: true, version: true } });
      return tx.feeRuleVersion.create({
        data: {
          version: (prev?.version ?? 0) + 1,
          status: opts.draft ? "DRAFT" : "ACTIVE",
          effectiveFrom: opts.draft ? null : (opts.effectiveFrom ?? new Date()),
          changedBy: actor.id,
          reason,
          rentMonthlyMultiplier: content.rentFormula.monthlyMultiplier,
          rentFallbackMultiplier: content.rentFormula.fallbackMultiplier,
          rentFallbackThreshold: content.rentFormula.fallbackThreshold,
          ...(content.rentFormula.annualRentDivisor !== undefined ? { annualRentDivisor: content.rentFormula.annualRentDivisor } : {}),
          officetelMaxAreaM2: content.officetelMaxAreaM2 ?? null,
          note: content.note ?? null,
          roundingMode: content.rounding.mode,
          roundingUnit: content.rounding.unit,
          remainderPartyTypeId: content.remainderPartyTypeId,
          ...(content.unresolvedShareTo !== undefined ? { unresolvedShareTo: content.unresolvedShareTo } : {}),
          brackets: { create: content.brackets.map((b) => ({ propertyClass: b.propertyClass, dealKind: b.dealKind, minAmount: b.minAmount, maxAmount: b.maxAmount, rateBp: b.rateBp, capAmount: b.capAmount, negotiable: b.negotiable ?? false, note: b.note })) },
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
    actor, action: opts.draft ? "feeRules.version.createDraft" : "feeRules.version.create", targetType: "fee_rule_version", targetId: created.id,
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

/**
 * POST /api/admin/fee-rules/derive body → new version = base (default: in force) + changes. Group replacement:
 * a split group (dealKind, payerSide) or bracket group (propertyClass, dealKind) given in `changes` replaces that group
 * entirely (rows: [] removes it); everything not mentioned is copied. Full validation as for a new version.
 */
export async function deriveFeeRuleVersionFromBody(db: Db, body: unknown, actor: Actor, ip?: string) {
  const b = feeRuleDeriveSchema.parse(body);
  const ch = b.changes;
  return deriveFeeRuleVersion(
    db,
    (c) => {
      let splits = c.splits;
      for (const g of ch.splitGroups ?? []) {
        splits = splits.filter((s) => !(s.dealKind === g.dealKind && s.payerSide === g.payerSide));
        splits.push(...g.rows.map((r) => ({ dealKind: g.dealKind, payerSide: g.payerSide, partyTypeId: r.partyTypeId, ratioBp: r.ratioBp })));
      }
      let brackets = c.brackets;
      for (const g of ch.bracketGroups ?? []) {
        brackets = brackets.filter((x) => !(x.propertyClass === g.propertyClass && x.dealKind === g.dealKind));
        brackets.push(...g.rows.map((r) => ({ propertyClass: g.propertyClass, dealKind: g.dealKind, ...r })));
      }
      return {
        ...c,
        splits,
        brackets,
        rentFormula: { ...c.rentFormula, ...(ch.rentFormula ?? {}) },
        rounding: ch.rounding ?? c.rounding,
        remainderPartyTypeId: ch.remainderPartyTypeId ?? c.remainderPartyTypeId,
        unresolvedShareTo: ch.unresolvedShareTo ?? c.unresolvedShareTo,
        officetelMaxAreaM2: ch.officetelMaxAreaM2 !== undefined ? ch.officetelMaxAreaM2 : c.officetelMaxAreaM2,
        note: ch.note !== undefined ? ch.note : c.note,
      };
    },
    actor,
    { reason: b.reason, effectiveFrom: b.effectiveFrom ? new Date(b.effectiveFrom) : undefined, draft: b.draft, ip, from: b.from },
  );
}

/** POST /api/admin/fee-rules body → new version. */
export async function createFeeRuleVersionFromBody(db: Db, body: unknown, actor: Actor, ip?: string) {
  const b = feeRuleCreateSchema.parse(body);
  const { reason, effectiveFrom, draft, ...content } = b;
  return createFeeRuleVersion(db, content, actor, { reason, effectiveFrom: effectiveFrom ? new Date(effectiveFrom) : undefined, draft, ip });
}

export async function feeRulesOverview(db: Db) {
  const [current, versions, partyTypes] = await Promise.all([
    getFeeRuleVersionAt(db),
    db.feeRuleVersion.findMany({ orderBy: { version: "desc" }, select: { id: true, version: true, status: true, effectiveFrom: true, changedBy: true, reason: true, createdAt: true, activatedAt: true } }),
    db.partyType.findMany({ orderBy: [{ sort: "asc" }, { code: "asc" }] }),
  ]);
  return {
    current: current ? serializeFeeRuleVersion(current) : null,
    versions: versions.map(serializeFeeRuleHeader),
    /** version numbers of drafts waiting for review / activation */
    drafts: versions.filter((v) => v.status === "DRAFT").map((v) => v.version),
    partyTypes: partyTypes.map(serializePartyType),
  };
}

/**
 * POST /api/admin/fee-rules/:version/activate {reason, effectiveFrom?} — DRAFT → ACTIVE (in force from effectiveFrom,
 * default now; never in the past). Re-validated against the current party types. 409 NOT_DRAFT / DRAFT_OUTDATED.
 * ADMIN, audited (feeRules.version.activate).
 */
export async function activateFeeRuleVersion(db: Db, version: number, body: unknown, actor: Actor, ip?: string, now = new Date()) {
  const b = feeRuleActivateSchema.parse(body);
  const v = await getFeeRuleVersionByNumber(db, version);
  if (!v) throw notFound();
  if (v.status !== "DRAFT") throw new ApiError(409, "NOT_DRAFT", "초안이 아닌 버전입니다. 이미 적용된 버전은 바꿀 수 없습니다.", { version, status: v.status });
  const newer = await db.feeRuleVersion.findMany({ where: { status: "ACTIVE", createdAt: { gt: v.createdAt } }, select: { version: true }, orderBy: { version: "asc" } });
  if (newer.length)
    throw new ApiError(409, "DRAFT_OUTDATED", `이 초안을 만든 뒤 새 버전(${newer.map((n) => `v${n.version}`).join(", ")})이 적용되었습니다. 초안의 나머지 규칙이 옛 값일 수 있으니, 지금 적용 중인 버전에서 새로 만드세요.`, { newer: newer.map((n) => n.version) });
  const effectiveFrom = b.effectiveFrom ? new Date(b.effectiveFrom) : now;
  assertEffectiveFromNotPast(effectiveFrom, now);
  const { warnings } = validateFeeRuleContent(versionToContent(v), await loadPartyTypes(db));
  await db.$transaction(async (tx) => {
    const u = await tx.feeRuleVersion.updateMany({ where: { id: v.id, status: "DRAFT" }, data: { status: "ACTIVE", effectiveFrom, activatedAt: now, activatedBy: actor.id } });
    if (u.count !== 1) throw new ApiError(409, "STATUS_CHANGED", "다른 사용자가 먼저 처리했습니다. 새로고침 후 다시 시도하세요.");
    await writeAudit(tx, {
      actor, action: "feeRules.version.activate", targetType: "fee_rule_version", targetId: v.id,
      before: { version, status: "DRAFT", effectiveFrom: null }, after: { version, status: "ACTIVE", effectiveFrom: effectiveFrom.toISOString(), reason: b.reason.trim() }, ip,
    });
  });
  const out = serializeFeeRuleVersion((await getFeeRuleVersionByNumber(db, version))!);
  return { ...out, warnings: [...new Set([...out.warnings, ...warnings])] };
}
