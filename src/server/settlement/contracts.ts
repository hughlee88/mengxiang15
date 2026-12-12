/**
 * Contracts (one per inquiry). At creation the fee rule version in force is copied into feeRuleSnapshot; a DB
 * trigger keeps the snapshot frozen. Per-contract exceptions (HANDOFF 3.6 A-5) go into `override` with a
 * mandatory reason; every change is kept in contract_override_history and audit_logs.
 * Fee/split calculation: ./contract-settlement.ts (persisted on confirm, rebuilt when the override changes).
 */
import { writeAudit, toJsonSafe } from "../audit";
import { ApiError, notFound } from "../errors";
import { Prisma, type Db, type Role, type Tx } from "../db";
import { AccountKind, FeeDealKind, PartyResolver } from "../db/generated/enums";
import { assertAccountsExist, RESOLVER_ACCOUNT_KIND } from "./accounts";
import { persistContractSettlement, type ContractFeeInputs } from "./contract-settlement";
import { statutoryMaxFee, type FeeSnapshot } from "./engine";
import { buildFeeRuleSnapshot, getFeeRuleVersionAt } from "./fee-rules";
import { loadPartyTypes } from "./party-types";
import { contractOverrideSchema } from "./schemas";
import { checkSaleRulesConfigured, OVERRIDE_FEE_ABOVE_MAX, validateContractOverride, type ContractOverride } from "./validate";

type Actor = { id: string; role: Role };

export interface CreateContractInput {
  inquiryId: string;
  dealKind: FeeDealKind;
  contractAmount?: bigint | null;
  deposit?: bigint | null;
  monthlyRent?: bigint | null;
  /** 연세 (alternative to monthlyRent) */
  annualRent?: bigint | null;
  /** frozen fee calculation inputs (confirmed submissions only) */
  feeInputs?: ContractFeeInputs | null;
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
  /** ad-fee contracts (2026-12-12): the party types of the ad fee split replace the snapshot's split rows */
  adFeeRows?: readonly { partyTypeId: string; code: string; resolver: string; ratioBp: number }[] | null,
): Promise<{ payees: PayeeSnapshot; warnings: string[] }> {
  const inq = await tx.inquiry.findUniqueOrThrow({ where: { id: inquiryId }, select: { storeId: true, officeId: true, interpreterId: true, targetType: true, targetId: true } });
  const listing = inq.targetType === "listing" && inq.targetId ? await tx.listing.findUnique({ where: { id: inq.targetId }, select: { officeId: true } }) : null;
  const sources = { storeId: inq.storeId, officeId: listing?.officeId ?? inq.officeId, interpreterId: inq.interpreterId };
  const byResolver: Partial<Record<PartyResolver, string | null>> = {
    [PartyResolver.OFFICE]: sources.officeId, [PartyResolver.ATTRIBUTED_STORE]: sources.storeId, [PartyResolver.ASSIGNED_INTERPRETER]: sources.interpreterId,
  };
  const rows = adFeeRows ? adFeeRows.map((r) => ({ partyTypeId: r.partyTypeId, ratioBp: r.ratioBp })) : snapshot.splits.filter((s) => s.dealKind === dealKind);
  const ids = [...new Set([...rows.map((s) => s.partyTypeId), snapshot.remainderPartyTypeId])];
  const info = (id: string) => adFeeRows?.find((r) => r.partyTypeId === id) ?? snapshot.partyTypes[id];
  const warnings: string[] = [];
  const parties = ids.map((id): PayeeEntry => {
    const pt = info(id)!;
    const resolver = pt.resolver as PartyResolver;
    const kind = RESOLVER_ACCOUNT_KIND[resolver];
    const accountKind = kind === null || kind === "BY_PRODUCT" || kind === "EXPLICIT" ? null : kind;
    const accountId = accountKind ? (byResolver[resolver] ?? null) : null;
    const share = rows.some((s) => s.partyTypeId === id && s.ratioBp > 0);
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
  const { payees, warnings: payeeWarnings } = await resolveContractPayees(tx, input.inquiryId, input.dealKind, snapshot, input.feeInputs?.adFee?.rows ?? null);
  const contract = await tx.contract.create({
    data: {
      inquiryId: input.inquiryId, currentForInquiryId: input.inquiryId, supersedesId: input.supersedesId ?? null,
      dealKind: input.dealKind, contractAmount: input.contractAmount ?? null, deposit: input.deposit ?? null,
      monthlyRent: input.monthlyRent ?? null, annualRent: input.annualRent ?? null,
      feeInputs: input.feeInputs ? (toJsonSafe(input.feeInputs) as Prisma.InputJsonValue) : Prisma.DbNull, feeRuleVersionId: version.id, feeRuleSnapshot: snapshot as Prisma.InputJsonValue,
      payeeSnapshot: payees as unknown as Prisma.InputJsonValue, createdBy: actor.id,
    },
  });
  await writeAudit(tx, { actor, action: "contract.create", targetType: "contract", targetId: contract.id, after: { ...contract, feeRuleSnapshot: undefined, feeRuleVersion: version.version } });
  const warnings: string[] = [];
  // ad-fee contracts never split the brokerage fee → missing sale rules do not matter
  if (input.dealKind === FeeDealKind.SALE && !input.feeInputs?.adFee && !checkSaleRulesConfigured(version).configured) warnings.push("SALE_RULES_MISSING");
  warnings.push(...payeeWarnings);
  return { contract, warnings };
}

/**
 * Sets (or clears with `override = null`) the per-contract exception. Reason is always required.
 * ADMIN-only: callers must check the "settlement:manage" action.
 * A confirmed contract's fees / shares are rebuilt in the same transaction (409 PAYOUT_LOCKED once a share is in a
 * payout). Payee accounts are validated against the party type's resolver (validateContractOverride) and must exist
 * (400 ACCOUNT_NOT_FOUND). Returns the contract + warnings: rebuild warnings and OVERRIDE_FEE_ABOVE_MAX:<side> when a
 * manual fee exceeds the statutory maximum of that side (rate sheet of the contract's snapshot) — a warning, not a block.
 */
export async function setContractOverride(db: Db, contractId: string, overrideBody: unknown | null, reason: string, actor: Actor, ip?: string) {
  const why = (reason ?? "").trim();
  if (!why) throw new ApiError(400, "OVERRIDE_REASON_REQUIRED", "예외 처리 사유를 입력하세요.");
  const contract = await db.contract.findUnique({ where: { id: contractId }, include: { submission: { select: { adFeePaidAmount: true } } } });
  if (!contract) throw notFound();
  if (contract.supersededAt) throw new ApiError(409, "CONTRACT_SUPERSEDED", "대체된 (이력) 계약은 바꿀 수 없습니다.");
  const adFee = !!(contract.feeInputs as ContractFeeInputs | null)?.adFee;
  let next: Prisma.InputJsonValue | null = null;
  const feeWarnings: string[] = [];
  if (overrideBody !== null) {
    const o = validateContractOverride(contractOverrideSchema.parse(overrideBody), contract.dealKind, await loadPartyTypes(db), { adFee });
    await assertAccountsExist(db, o.splits);
    if (!adFee) feeWarnings.push(...overrideFeeWarnings(o, contract));
    next = toJsonSafe(o) as Prisma.InputJsonValue;
  }
  // receipts were checked against the ad fee + VAT: correct the amount only after undoing every receipt record
  const prevAd = (contract.override as { feeAmounts?: Record<string, unknown> } | null)?.feeAmounts?.AD_FEE ?? null;
  const nextAd = (next as { feeAmounts?: Record<string, unknown> } | null)?.feeAmounts?.AD_FEE ?? null;
  if (adFee && (contract.submission?.adFeePaidAmount ?? BigInt(0)) > BigInt(0) && String(prevAd) !== String(nextAd))
    throw new ApiError(409, "AD_FEE_RECEIVED", "광고료 입금이 이미 기록되어 금액을 바꿀 수 없습니다. 입금 기록을 모두 취소한 뒤 바꾸세요.");
  const now = new Date();
  let warnings: string[] = [];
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
    if (contract.feeInputs) warnings = (await persistContractSettlement(tx, contractId, actor)).warnings;
    return u;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  return Object.assign(updated, { warnings: [...feeWarnings, ...warnings] });
}

/** OVERRIDE_FEE_ABOVE_MAX:<side> for manual fees above the statutory max of the side (contracts with fee inputs only). */
function overrideFeeWarnings(
  o: ContractOverride,
  c: { dealKind: FeeDealKind; deposit: bigint | null; monthlyRent: bigint | null; annualRent: bigint | null; contractAmount: bigint | null; feeRuleSnapshot: unknown; feeInputs: unknown },
): string[] {
  const inputs = c.feeInputs as ContractFeeInputs | null;
  if (!inputs) return [];
  const out: string[] = [];
  for (const [side, fee] of Object.entries(o.feeAmounts) as [string, bigint | undefined][]) {
    if (fee === undefined) continue;
    let max: bigint | null = null;
    try {
      max = statutoryMaxFee(c.feeRuleSnapshot as FeeSnapshot, {
        dealKind: c.dealKind, deposit: c.deposit, monthlyRent: c.monthlyRent, annualRent: c.annualRent, salePrice: c.contractAmount, propertyClass: inputs.propertyClass,
      });
    } catch {
      max = null; // incomplete amounts: nothing to compare with
    }
    if (max !== null && fee > max) out.push(`${OVERRIDE_FEE_ABOVE_MAX}:${side}`);
  }
  return out;
}

/**
 * "현재 규칙 적용" (ADMIN): the contract keeps its snapshot; the split rows of the version in force NOW for its deal
 * kind are recorded as the contract override (appliedFeeRuleVersion = that version, reason required) and the shares are
 * rebuilt. Manual fee amounts of an existing override are kept. 409 RULES_MISSING_IN_CURRENT when the current version
 * has no rows for the deal kind either.
 */
export async function applyCurrentRulesToContract(db: Db, contractId: string, reason: string, actor: Actor, ip?: string) {
  const contract = await db.contract.findUnique({ where: { id: contractId }, select: { id: true, dealKind: true, override: true, feeInputs: true } });
  if (!contract) throw notFound();
  if ((contract.feeInputs as ContractFeeInputs | null)?.adFee)
    throw new ApiError(409, "AD_FEE_CONTRACT", "광고료 계약은 중개보수를 배분하지 않아 '현재 규칙 적용'이 없습니다. 광고료 배분을 바꾸려면 건별 예외를 쓰세요.");
  const v = await getFeeRuleVersionAt(db);
  if (!v) throw new ApiError(500, "FEE_RULES_MISSING", "적용할 수수료 규칙 버전이 없습니다.");
  const rows = v.splitRules.filter((s) => s.dealKind === contract.dealKind);
  if (!rows.length) throw new ApiError(409, "RULES_MISSING_IN_CURRENT", "현재 규칙에도 이 거래 종류의 배분 규칙이 없습니다. 설정에서 먼저 입력하세요.", { dealKind: contract.dealKind, version: v.version });
  const prev = (contract.override ?? null) as { feeAmounts?: Record<string, string | number> } | null;
  const body = {
    splits: rows.map((r) => ({ payerSide: r.payerSide, partyTypeId: r.partyTypeId, ratioBp: r.ratioBp })),
    feeAmounts: prev?.feeAmounts ?? {},
    appliedFeeRuleVersion: v.version,
  };
  return setContractOverride(db, contractId, body, reason, actor, ip);
}
