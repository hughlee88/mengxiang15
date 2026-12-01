/**
 * Contracts (one per inquiry). At creation the fee rule version in force is copied into feeRuleSnapshot; a DB
 * trigger keeps the snapshot frozen. Per-contract exceptions (HANDOFF 3.6 A-5) go into `override` with a
 * mandatory reason; every change is kept in contract_override_history and audit_logs.
 * Fee/split CALCULATION is W4 (not here).
 */
import { writeAudit, toJsonSafe } from "../audit";
import { ApiError, notFound } from "../errors";
import { Prisma, type Db, type Role, type Tx } from "../db";
import { AccountKind, FeeDealKind, PartyResolver } from "../db/generated/enums";
import { RESOLVER_ACCOUNT_KIND } from "./accounts";
import { buildFeeRuleSnapshot, getFeeRuleVersionAt } from "./fee-rules";
import { loadPartyTypes } from "./party-types";
import { contractOverrideSchema } from "./schemas";
import { checkSaleRulesConfigured, validateContractOverride } from "./validate";

type Actor = { id: string; role: Role };

export interface CreateContractInput {
  inquiryId: string;
  dealKind: FeeDealKind;
  contractAmount?: bigint | null;
  deposit?: bigint | null;
  monthlyRent?: bigint | null;
  /** rule version in force at this time (default now) */
  at?: Date;
}

/** One party type's payee, frozen at contract creation. accountId null = platform keeps it / not resolvable. */
export interface PayeeEntry {
  partyTypeId: string;
  code: string;
  resolver: PartyResolver;
  accountKind: AccountKind | null;
  accountId: string | null;
}
export interface PayeeSnapshot {
  resolvedAt: string;
  /** the inquiry facts the resolvers read (귀속 매장, 매물 사무소, 배정 통역원) at that moment */
  sources: { storeId: string | null; officeId: string | null; interpreterId: string | null };
  parties: PayeeEntry[];
}

/**
 * Resolves every party type of the snapshot (split rows of this deal kind + remainder party) to an account through
 * its resolver (data), never by party name. MANUAL / PRODUCT_SUPPLIER cannot be resolved for a real-estate contract
 * (accountId null + PAYEE_UNRESOLVED warning) — the operator assigns them in W4 settlement.
 */
export async function resolveContractPayees(
  tx: Tx | Db, inquiryId: string, dealKind: FeeDealKind, snapshot: { splits: { dealKind: string; partyTypeId: string; ratioBp: number }[]; remainderPartyTypeId: string; partyTypes: Record<string, { code: string; resolver: string }> },
): Promise<{ payees: PayeeSnapshot; warnings: string[] }> {
  const inq = await tx.inquiry.findUniqueOrThrow({ where: { id: inquiryId }, select: { storeId: true, officeId: true, interpreterId: true, targetType: true, targetId: true } });
  const listing = inq.targetType === "listing" && inq.targetId ? await tx.listing.findUnique({ where: { id: inq.targetId }, select: { officeId: true } }) : null;
  const sources = { storeId: inq.storeId, officeId: listing?.officeId ?? inq.officeId, interpreterId: inq.interpreterId };
  const byResolver: Partial<Record<PartyResolver, string | null>> = {
    [PartyResolver.OFFICE]: sources.officeId, [PartyResolver.ATTRIBUTED_STORE]: sources.storeId, [PartyResolver.ASSIGNED_INTERPRETER]: sources.interpreterId,
  };
  const ids = [...new Set([...snapshot.splits.filter((s) => s.dealKind === dealKind).map((s) => s.partyTypeId), snapshot.remainderPartyTypeId])];
  const warnings: string[] = [];
  const parties = ids.map((id): PayeeEntry => {
    const pt = snapshot.partyTypes[id];
    const resolver = pt.resolver as PartyResolver;
    const kind = RESOLVER_ACCOUNT_KIND[resolver];
    const accountKind = kind === null || kind === "BY_PRODUCT" || kind === "EXPLICIT" ? null : kind;
    const accountId = accountKind ? (byResolver[resolver] ?? null) : null;
    const share = snapshot.splits.some((s) => s.dealKind === dealKind && s.partyTypeId === id && s.ratioBp > 0);
    if (kind !== null && !accountId && share) warnings.push(`PAYEE_UNRESOLVED:${pt.code}`);
    return { partyTypeId: id, code: pt.code, resolver, accountKind, accountId };
  });
  return { payees: { resolvedAt: new Date().toISOString(), sources, parties }, warnings };
}

/**
 * Creates the contract with a snapshot of the fee rule version in force and the payees resolved now (both frozen by
 * DB triggers). `supersedesId`: the legacy contract this one replaces (the caller has already retired it).
 * Returns warnings (e.g. SALE_RULES_MISSING, PAYEE_UNRESOLVED:<code>).
 */
export async function createContract(tx: Tx, input: CreateContractInput & { supersedesId?: string }, actor: Actor) {
  const inquiry = await tx.inquiry.findUnique({ where: { id: input.inquiryId }, select: { id: true } });
  if (!inquiry) throw notFound("문의를 찾을 수 없습니다.");
  const version = await getFeeRuleVersionAt(tx, input.at ?? new Date());
  if (!version) throw new ApiError(500, "FEE_RULES_MISSING", "적용할 수수료 규칙 버전이 없습니다.");
  const snapshot = await buildFeeRuleSnapshot(tx, version);
  const { payees, warnings: payeeWarnings } = await resolveContractPayees(tx, input.inquiryId, input.dealKind, snapshot);
  const contract = await tx.contract.create({
    data: {
      inquiryId: input.inquiryId, currentForInquiryId: input.inquiryId, supersedesId: input.supersedesId ?? null,
      dealKind: input.dealKind, contractAmount: input.contractAmount ?? null, deposit: input.deposit ?? null,
      monthlyRent: input.monthlyRent ?? null, feeRuleVersionId: version.id, feeRuleSnapshot: snapshot as Prisma.InputJsonValue,
      payeeSnapshot: payees as unknown as Prisma.InputJsonValue, createdBy: actor.id,
    },
  });
  await writeAudit(tx, { actor, action: "contract.create", targetType: "contract", targetId: contract.id, after: { ...contract, feeRuleSnapshot: undefined, feeRuleVersion: version.version } });
  const warnings: string[] = [];
  if (input.dealKind === FeeDealKind.SALE && !checkSaleRulesConfigured(version).configured) warnings.push("SALE_RULES_MISSING");
  warnings.push(...payeeWarnings);
  return { contract, warnings };
}

/**
 * Sets (or clears with `override = null`) the per-contract exception. Reason is always required.
 * ADMIN-only: callers must check the "settlement:manage" action.
 */
export async function setContractOverride(db: Db, contractId: string, overrideBody: unknown | null, reason: string, actor: Actor, ip?: string) {
  const why = (reason ?? "").trim();
  if (!why) throw new ApiError(400, "OVERRIDE_REASON_REQUIRED", "예외 처리 사유를 입력하세요.");
  const contract = await db.contract.findUnique({ where: { id: contractId } });
  if (!contract) throw notFound();
  let next: Prisma.InputJsonValue | null = null;
  if (overrideBody !== null) {
    const o = contractOverrideSchema.parse(overrideBody);
    validateContractOverride(o, contract.dealKind, await loadPartyTypes(db));
    next = toJsonSafe(o) as Prisma.InputJsonValue;
  }
  const now = new Date();
  const updated = await db.$transaction(async (tx) => {
    const u = await tx.contract.update({
      where: { id: contractId },
      data: next === null
        ? { override: Prisma.DbNull, overrideReason: null, overriddenBy: null, overriddenAt: null }
        : { override: next, overrideReason: why, overriddenBy: actor.id, overriddenAt: now },
    });
    await tx.contractOverrideHistory.create({
      data: { contractId, before: contract.override ?? Prisma.DbNull, after: next ?? Prisma.DbNull, reason: why, changedBy: actor.id, at: now },
    });
    await writeAudit(tx, { actor, action: next === null ? "contract.override.clear" : "contract.override.set", targetType: "contract", targetId: contractId, before: { override: contract.override, reason: contract.overrideReason }, after: { override: next, reason: why }, ip });
    return u;
  });
  return updated;
}
