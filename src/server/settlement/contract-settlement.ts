/**
 * Settlement persistence of one contract (W4): brokerage_fees (per paying side) + fee_splits, computed by the pure
 * engine from the contract's FROZEN inputs only — fee rule snapshot, fee inputs (property class, agreed rates, paying
 * sides, VAT flag), payee snapshot and the contract override. Current rules are never read here (snapshot principle);
 * "apply current rules" is an explicit ADMIN override with a reason.
 *
 * Rebuilt only on confirm and on override changes, and refused (409 PAYOUT_LOCKED) once any share is in a payout.
 */
import { moneyToApi } from "@/lib/money";
import { ApiError } from "../errors";
import { Prisma, type Db, type Tx } from "../db";
import { AccountKind, type FeeCollectedFrom, type FeeDealKind, type FeePropertyClass, type FeeSide } from "../db/generated/enums";
import { getSetting } from "../settings";
import { adFeeLines, adFeeVat, shareBasisAt, splitAdFee, type AdFeeInputs } from "./ad-fee";
import type { PayeeSnapshot } from "./contracts";
import {
  computeBrokerageFee, isOfficetel, paySidesOf, resolvePayee, resolvePropertyClass, shareStatus, splitFee, unresolvedShareRule, UNRESOLVED_TO_PLATFORM, won,
  type FeeSnapshot, type PayeeAccount, type PropertyFacts,
} from "./engine";
import { PAYER_SIDES } from "./validate";

type DbLike = Db | Tx;

/** contracts.fee_inputs (JSON, frozen at confirm) */
export interface ContractFeeInputs {
  propertyClass: FeePropertyClass;
  facts: PropertyFacts & { areaM2: string | null };
  officetelQualified: boolean | null;
  feeCollectedFrom: FeeCollectedFrom;
  paySides: FeeSide[];
  agreedRateBp: Partial<Record<FeeSide, number>>;
  brokerVatIncluded: boolean;
  /** settings tax.vat.bp at confirm when brokerVatIncluded, else null */
  brokerVatBp: number | null;
  /**
   * 광고료 (owner decision 2026-12-12): present on every contract confirmed since then. The brokerage fees above are then
   * a REFERENCE only (stored, never split); the ad fee is split instead. Absent = legacy contract (old split model).
   */
  adFee?: AdFeeInputs;
}

export interface FeeInputSource {
  dealKind: FeeDealKind;
  officetelQualified: boolean | null;
  agreedRateBp: Partial<Record<FeeSide, number>>;
  feeCollectedFrom: FeeCollectedFrom;
  brokerVatIncluded: boolean;
}

/** Parses contract_submissions.agreed_rate_bp JSON. */
export function agreedRatesOf(v: unknown): Partial<Record<FeeSide, number>> {
  if (!v || typeof v !== "object") return {};
  const out: Partial<Record<FeeSide, number>> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (typeof x === "number") out[k as FeeSide] = x;
  return out;
}

/**
 * Validates the fee-related submission fields against the listing and builds the frozen fee inputs.
 *  - 422 PROPERTY_CLASS_UNKNOWN: listing has neither 중개대상물 종류 nor type
 *  - 400 OFFICETEL_QUALIFICATION_REQUIRED: officetel listing without the broker's explicit officetelQualified
 *  - 400 AGREED_RATE_SIDE_INVALID: agreed rate for a side that does not pay / does not exist for the deal kind
 */
export async function buildFeeInputs(db: DbLike, src: FeeInputSource, listing: { objType: string | null; ptype: string | null; areaM2: Prisma.Decimal | null }, at = new Date()): Promise<ContractFeeInputs> {
  const facts = { objType: listing.objType, ptype: listing.ptype, areaM2: listing.areaM2 ? listing.areaM2.toString() : null };
  assertFeeFields(src, facts);
  const propertyClass = resolvePropertyClass(facts, src.officetelQualified)!;
  const brokerVatBp = src.brokerVatIncluded ? await getSetting(db, "tax.vat.bp", at) : null;
  return {
    propertyClass, facts, officetelQualified: src.officetelQualified, feeCollectedFrom: src.feeCollectedFrom,
    paySides: paySidesOf(src.dealKind, src.feeCollectedFrom), agreedRateBp: src.agreedRateBp, brokerVatIncluded: src.brokerVatIncluded, brokerVatBp,
  };
}

/** Pure part of buildFeeInputs (also used on submit / patch for early feedback). */
export function assertFeeFields(src: FeeInputSource, facts: PropertyFacts) {
  if (resolvePropertyClass(facts, src.officetelQualified ?? false) === null)
    throw new ApiError(422, "PROPERTY_CLASS_UNKNOWN", "매물의 중개대상물 종류가 없어 중개보수 요율을 정할 수 없습니다. 매물 정보를 먼저 입력하세요.");
  if (isOfficetel(facts) && src.officetelQualified === null)
    throw new ApiError(400, "OFFICETEL_QUALIFICATION_REQUIRED", "오피스텔은 주거용 요건(전용 85㎡ 이하 + 입식부엌·화장실·목욕시설) 충족 여부를 확인해 입력하세요.");
  const sides = paySidesOf(src.dealKind, src.feeCollectedFrom);
  const bad = (Object.keys(src.agreedRateBp) as FeeSide[]).filter((s) => !PAYER_SIDES[src.dealKind].includes(s) || !sides.includes(s));
  if (bad.length) throw new ApiError(400, "AGREED_RATE_SIDE_INVALID", "합의 요율은 수수료를 내는 쪽에만 입력합니다.", { sides: bad, paySides: sides });
}

interface StoredOverride {
  splits: { payerSide: FeeSide; partyTypeId: string; accountKind: string | null; accountId: string | null; ratioBp: number }[];
  feeAmounts: Partial<Record<FeeSide, string | number>>;
  appliedFeeRuleVersion?: number | null;
}

function manualFeesOf(o: StoredOverride | null): Partial<Record<FeeSide, bigint>> {
  const out: Partial<Record<FeeSide, bigint>> = {};
  for (const [k, v] of Object.entries(o?.feeAmounts ?? {})) if (v !== null && v !== undefined) out[k as FeeSide] = BigInt(v);
  return out;
}

/**
 * (Re)builds brokerage_fees + fee_splits of a contract from its frozen data. Returns warnings:
 * RULES_MISSING:<side> (no split rows → not payable until an override), FEE_BRACKET_MISSING:<side>,
 * UNRESOLVED_TO_PLATFORM:<side>:<party code> (no payee; kept by the remainder party per the snapshot rule).
 * Ad-fee contracts (feeInputs.adFee): reference fee rows per paying side (no splits, no RULES_MISSING, a negotiable
 * bracket without agreed rate is computed at the maximum) + one AD_FEE row split by the frozen ad-fee rows (or the
 * override rows with payerSide AD_FEE / override amount feeAmounts.AD_FEE).
 * Throws 422 AGREED_RATE_* (engine) and 409 PAYOUT_LOCKED.
 */
export async function persistContractSettlement(tx: Tx, contractId: string, actor: { id: string }) {
  const c = await tx.contract.findUniqueOrThrow({
    where: { id: contractId },
    select: { id: true, dealKind: true, deposit: true, monthlyRent: true, annualRent: true, contractAmount: true, feeRuleSnapshot: true, feeInputs: true, payeeSnapshot: true, override: true },
  });
  if (!c.feeInputs) throw new ApiError(409, "CONTRACT_NOT_SETTLEABLE", "확인된 계약 내용이 없는 (이전 방식) 계약은 정산하지 않습니다.");
  const locked = await tx.feeSplit.count({ where: { payoutId: { not: null }, fee: { contractId } } });
  if (locked > 0) throw new ApiError(409, "PAYOUT_LOCKED", "이미 지급(정산)에 포함된 몫이 있어 다시 계산할 수 없습니다.", { paidShares: locked });

  const snap = c.feeRuleSnapshot as unknown as FeeSnapshot;
  const inputs = c.feeInputs as unknown as ContractFeeInputs;
  const payees = c.payeeSnapshot as unknown as PayeeSnapshot | null;
  const override = (c.override ?? null) as unknown as StoredOverride | null;
  const adFee = inputs.adFee ?? null;
  const result = computeBrokerageFee(snap, {
    dealKind: c.dealKind, deposit: c.deposit, monthlyRent: c.monthlyRent, annualRent: c.annualRent, salePrice: c.contractAmount,
    propertyClass: inputs.propertyClass, paySides: inputs.paySides, agreedRateBp: inputs.agreedRateBp, brokerVatBp: inputs.brokerVatBp,
    manualFees: adFee ? {} : manualFeesOf(override), reference: !!adFee,
  });

  // party types for payees not in the payee snapshot (override rows) — resolver is immutable per party type
  const extraIds = [...new Set((override?.splits ?? []).map((s) => s.partyTypeId))].filter((id) => !payees?.parties.some((p) => p.partyTypeId === id));
  const extra = extraIds.length ? await tx.partyType.findMany({ where: { id: { in: extraIds } }, select: { id: true, resolver: true } }) : [];
  const sources = payees?.sources ?? { storeId: null, officeId: null, interpreterId: null };
  const payeeOf = (partyTypeId: string): PayeeAccount => {
    const p = payees?.parties.find((x) => x.partyTypeId === partyTypeId);
    if (p) return { accountKind: p.accountKind, accountId: p.accountId };
    const r = extra.find((x) => x.id === partyTypeId)?.resolver ?? snap.partyTypes[partyTypeId]?.resolver;
    return r ? resolvePayee(r, sources) : { accountKind: null, accountId: null };
  };
  const adRow = (partyTypeId: string) => adFee?.rows.find((r) => r.partyTypeId === partyTypeId);
  const resolverOf = (partyTypeId: string) =>
    extra.find((x) => x.id === partyTypeId)?.resolver ?? adRow(partyTypeId)?.resolver ?? snap.partyTypes[partyTypeId]?.resolver ?? payees?.parties.find((x) => x.partyTypeId === partyTypeId)?.resolver;
  const codeOf = (partyTypeId: string) => adRow(partyTypeId)?.code ?? snap.partyTypes[partyTypeId]?.code ?? payees?.parties.find((x) => x.partyTypeId === partyTypeId)?.code ?? partyTypeId;
  const unresolvedShareTo = unresolvedShareRule(snap);

  await tx.brokerageFee.deleteMany({ where: { contractId } });
  const warnings: string[] = [];
  if (adFee) {
    // 참고용 중개보수: kept for the record, never split
    for (const sf of result.sides) {
      if (sf.status === "BRACKET_MISSING") warnings.push(`FEE_BRACKET_MISSING:${sf.side}`);
      await tx.brokerageFee.create({
        data: {
          contractId, side: sf.side, transactionAmount: sf.transactionAmount, rateAppliedBp: sf.rateAppliedBp, capAmount: sf.capAmount, feeAmount: sf.fee,
          bracketId: sf.bracket?.id ?? null, propertyClass: result.propertyClass, maxRateBp: sf.maxRateBp, agreedRateBp: sf.agreedRateBp,
          negotiable: sf.bracket?.negotiable === true, capApplied: sf.capApplied, brokerVatAmount: sf.vatAmount, status: sf.status, source: "RULES", reference: true,
          explanation: { basis: jsonSafe(result.transaction.basis), feeVersion: snap.version, atMaxReference: sf.atMaxReference, lines: [...result.transaction.lines, ...sf.lines] } as Prisma.InputJsonValue,
          createdBy: actor.id,
        },
      });
    }
    // 광고료: split by the frozen rows (or the operator's override rows / amount)
    const ovRows = (override?.splits ?? []).filter((s) => s.payerSide === "AD_FEE");
    const manualRaw = override?.feeAmounts?.AD_FEE;
    const manual = manualRaw !== undefined && manualRaw !== null ? BigInt(manualRaw) : null;
    const amount = manual ?? BigInt(adFee.amount);
    const vat = manual !== null ? adFeeVat(amount, adFee.vatBp, adFee.rounding) : BigInt(adFee.vatAmount);
    const rows = ovRows.length
      ? ovRows.map((r) => ({ partyTypeId: r.partyTypeId, ratioBp: r.ratioBp, accountKind: (r.accountKind ?? null) as PayeeAccount["accountKind"], accountId: r.accountId ?? null }))
      : adFee.rows.map((r) => ({ partyTypeId: r.partyTypeId, ratioBp: r.ratioBp }));
    const shares = splitAdFee(amount, rows, adFee.rounding, adFee.remainderPartyTypeId, payeeOf, resolverOf);
    const nameOf = (id: string) => adRow(id)?.nameKo ?? snap.partyTypes[id]?.nameKo ?? codeOf(id);
    const lines = adFeeLines({ amount, vatBp: adFee.vatBp, vatAmount: vat, rows: rows.map((r) => ({ nameKo: nameOf(r.partyTypeId), ratioBp: r.ratioBp })), remainderName: nameOf(adFee.remainderPartyTypeId), splitSettingFrom: ovRows.length ? null : adFee.splitSettingFrom, manual: manual !== null });
    if (ovRows.length) lines.push("배분: 운영자 예외 규칙");
    for (const sh of shares) {
      if (sh.note !== UNRESOLVED_TO_PLATFORM) continue;
      warnings.push(`UNRESOLVED_TO_PLATFORM:AD_FEE:${codeOf(sh.partyTypeId)}`);
      lines.push(`${nameOf(sh.partyTypeId)} 몫 ${won(sh.amount)}: 받을 계정이 없어 ${nameOf(adFee.remainderPartyTypeId)} 귀속`);
    }
    await tx.brokerageFee.create({
      data: {
        contractId, side: "AD_FEE", transactionAmount: amount, feeAmount: amount, brokerVatAmount: vat, status: "OK",
        source: manual !== null || ovRows.length ? "OVERRIDE" : "RULES", reference: false,
        explanation: { adFee: true, lines } as Prisma.InputJsonValue,
        createdBy: actor.id,
        splits: { create: shares.map((s) => ({ partyTypeId: s.partyTypeId, accountKind: s.accountKind, accountId: s.accountId, ratioBp: s.ratioBp, amount: s.amount, isRemainder: s.isRemainder, note: s.note })) },
      },
    });
    return { warnings };
  }
  for (const sf of result.sides) {
    const ovRows = (override?.splits ?? []).filter((s) => s.payerSide === sf.side);
    const useOverride = ovRows.length > 0;
    const rows = useOverride
      ? ovRows.map((r) => ({ partyTypeId: r.partyTypeId, ratioBp: r.ratioBp, accountKind: (r.accountKind ?? null) as PayeeAccount["accountKind"], accountId: r.accountId ?? null }))
      : snap.splits.filter((s) => s.dealKind === c.dealKind && s.payerSide === sf.side).map((s) => ({ partyTypeId: s.partyTypeId, ratioBp: s.ratioBp }));
    const status = sf.status === "BRACKET_MISSING" ? "BRACKET_MISSING" : rows.length === 0 ? "RULES_MISSING" : "OK";
    if (status === "RULES_MISSING") warnings.push(`RULES_MISSING:${sf.side}`);
    if (status === "BRACKET_MISSING") warnings.push(`FEE_BRACKET_MISSING:${sf.side}`);
    const shares = status === "OK" ? splitFee(sf.fee, rows, snap.rounding, snap.remainderPartyTypeId, payeeOf, { unresolvedShareTo, resolverOf }) : [];
    for (const sh of shares) if (sh.note === UNRESOLVED_TO_PLATFORM) warnings.push(`UNRESOLVED_TO_PLATFORM:${sf.side}:${codeOf(sh.partyTypeId)}`);
    const lines = [...result.transaction.lines, ...sf.lines];
    if (useOverride) lines.push(`배분: 운영자 예외 규칙${override?.appliedFeeRuleVersion ? ` (규칙 v${override.appliedFeeRuleVersion} 적용)` : ""}`);
    else if (status === "RULES_MISSING") lines.push("배분 규칙이 없습니다 — 운영자가 규칙을 입력한 뒤 '현재 규칙 적용'을 해야 지급됩니다");
    const remainderName = snap.partyTypes[snap.remainderPartyTypeId]?.nameKo ?? codeOf(snap.remainderPartyTypeId);
    for (const sh of shares) if (sh.note === UNRESOLVED_TO_PLATFORM) lines.push(`${snap.partyTypes[sh.partyTypeId]?.nameKo ?? codeOf(sh.partyTypeId)} 몫 ${won(sh.amount)}: 받을 계정이 없어 ${remainderName} 귀속 (규칙 v${useOverride && override?.appliedFeeRuleVersion ? override.appliedFeeRuleVersion : snap.version})`);
    await tx.brokerageFee.create({
      data: {
        contractId, side: sf.side, transactionAmount: sf.transactionAmount, rateAppliedBp: sf.rateAppliedBp, capAmount: sf.capAmount, feeAmount: sf.fee,
        bracketId: sf.bracket?.id ?? null, propertyClass: result.propertyClass, maxRateBp: sf.maxRateBp, agreedRateBp: sf.agreedRateBp,
        negotiable: sf.bracket?.negotiable === true, capApplied: sf.capApplied, brokerVatAmount: sf.vatAmount, status,
        source: sf.source === "OVERRIDE" || useOverride ? "OVERRIDE" : "RULES",
        explanation: { basis: jsonSafe(result.transaction.basis), feeVersion: snap.version, lines } as Prisma.InputJsonValue,
        createdBy: actor.id,
        splits: { create: shares.map((s) => ({ partyTypeId: s.partyTypeId, accountKind: s.accountKind, accountId: s.accountId, ratioBp: s.ratioBp, amount: s.amount, isRemainder: s.isRemainder, note: s.note })) },
      },
    });
  }
  return { warnings };
}

function jsonSafe(o: object) {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "bigint" ? moneyToApi(v) : v]));
}

// ───────────────────────────── read / serialize ─────────────────────────────

export const feeInclude = {
  splits: { include: { partyType: { select: { code: true, nameKo: true, resolver: true, sort: true } }, payout: { select: { id: true, month: true, status: true, dueDate: true, paidAt: true } } }, orderBy: [{ isRemainder: "asc" }, { partyType: { sort: "asc" } }] },
} satisfies Prisma.BrokerageFeeInclude;
export type FeeWithSplits = Prisma.BrokerageFeeGetPayload<{ include: typeof feeInclude }>;

/** settlement basis facts of the contract's submission (null: none) */
export type SubmissionBasis = { paymentCompletedAt: Date | null; adFeePaidInFullOn?: Date | null } | null;

/** `basisAt`: the share's settlement basis (ad fee fully paid for AD_FEE, payment completion for legacy) — see shareBasisAt */
export function serializeShare(s: FeeWithSplits["splits"][number], basisAt: Date | null, accountName?: string | null) {
  return {
    id: s.id,
    partyTypeId: s.partyTypeId,
    partyCode: s.partyType.code,
    partyName: s.partyType.nameKo,
    accountKind: s.accountKind,
    accountId: s.accountId,
    accountName: accountName ?? null,
    ratioBp: s.ratioBp,
    amount: moneyToApi(s.amount),
    isRemainder: s.isRemainder,
    /** UNRESOLVED_TO_PLATFORM: no payee — kept by the platform (status RETAINED) */
    note: s.note,
    status: shareStatus({ resolver: s.partyType.resolver, accountId: s.accountId, note: s.note, paymentCompletedAt: basisAt, payout: s.payout }),
    payout: s.payout ? { id: s.payout.id, month: s.payout.month, status: s.payout.status, dueDate: s.payout.dueDate.toISOString().slice(0, 10), paidAt: s.payout.paidAt?.toISOString() ?? null } : null,
  };
}

export function serializeFee(f: FeeWithSplits, sub: SubmissionBasis, names: Map<string, string> = new Map()) {
  const ex = (f.explanation ?? {}) as { basis?: Record<string, unknown>; lines?: string[]; feeVersion?: number; atMaxReference?: boolean };
  const basisAt = shareBasisAt(f.side, sub);
  return {
    id: f.id,
    side: f.side,
    /** 참고용 중개보수 (ad-fee contracts): never split */
    reference: f.reference,
    /** reference fee of a negotiable bracket without an agreed rate: computed at the bracket maximum (상한 기준 참고) */
    atMaxReference: ex.atMaxReference === true,
    status: f.status,
    source: f.source,
    propertyClass: f.propertyClass,
    transactionAmount: moneyToApi(f.transactionAmount),
    basis: ex.basis ?? null,
    maxRateBp: f.maxRateBp,
    agreedRateBp: f.agreedRateBp,
    rateAppliedBp: f.rateAppliedBp,
    negotiable: f.negotiable,
    capAmount: moneyToApi(f.capAmount),
    capApplied: f.capApplied,
    /** fee EXCLUDING VAT (split) */
    feeAmount: moneyToApi(f.feeAmount),
    /** VAT the broker charges on top — display only, not split */
    brokerVatAmount: moneyToApi(f.brokerVatAmount),
    lines: ex.lines ?? [],
    splits: f.splits.map((s) => serializeShare(s, basisAt, s.accountKind && s.accountId ? (names.get(`${s.accountKind}:${s.accountId}`) ?? null) : null)),
  };
}

/** Display names of payee accounts ("KIND:id" → name). */
export async function accountNames(db: DbLike, accounts: { accountKind: string | null; accountId: string | null }[]): Promise<Map<string, string>> {
  const ids = (k: AccountKind) => [...new Set(accounts.filter((a) => a.accountKind === k && a.accountId).map((a) => a.accountId!))];
  // sequential on purpose: `db` may be an interactive transaction (one pg client — no concurrent queries)
  const offices = ids(AccountKind.OFFICE).length ? await db.brokerOffice.findMany({ where: { id: { in: ids(AccountKind.OFFICE) } }, select: { id: true, name: true } }) : [];
  const stores = ids(AccountKind.STORE).length ? await db.store.findMany({ where: { id: { in: ids(AccountKind.STORE) } }, select: { id: true, name: true, code: true } }) : [];
  const users = ids(AccountKind.USER).length ? await db.user.findMany({ where: { id: { in: ids(AccountKind.USER) } }, select: { id: true, name: true, nickname: true } }) : [];
  const agencies = ids(AccountKind.AGENCY).length ? await db.agency.findMany({ where: { id: { in: ids(AccountKind.AGENCY) } }, select: { id: true, name: true } }) : [];
  const partners = ids(AccountKind.PARTNER).length ? await db.partner.findMany({ where: { id: { in: ids(AccountKind.PARTNER) } }, select: { id: true, name: true } }) : [];
  const m = new Map<string, string>();
  for (const o of offices) m.set(`${AccountKind.OFFICE}:${o.id}`, o.name);
  for (const s of stores) m.set(`${AccountKind.STORE}:${s.id}`, `${s.name} (${s.code})`);
  for (const u of users) m.set(`${AccountKind.USER}:${u.id}`, u.name ?? u.nickname ?? u.id);
  for (const a of agencies) m.set(`${AccountKind.AGENCY}:${a.id}`, a.name);
  for (const p of partners) m.set(`${AccountKind.PARTNER}:${p.id}`, p.name);
  return m;
}

/** Fees + shares of a contract for API responses (AD_FEE row last). */
export async function contractSettlement(db: DbLike, contractId: string, sub: SubmissionBasis) {
  const fees = await db.brokerageFee.findMany({ where: { contractId }, include: feeInclude, orderBy: { side: "asc" } });
  const names = await accountNames(db, fees.flatMap((f) => f.splits));
  return fees.map((f) => serializeFee(f, sub, names));
}
