/**
 * Settlement engine — PURE functions (no DB, integer-only). HANDOFF 3.6 / owner rate sheet 2026-12-05.
 *
 *  computeBrokerageFee(snapshot, input): 거래금액 (rent conversion incl. 연세), bracket, rate (agreed ≤ max), cap, fee per
 *    paying side + Korean explanation lines for the UI.
 *  splitFee(...): the fee (VAT excluded) split by snapshot/override rows via splitAmount; remainder → snapshot remainder
 *    party; each row carries the payee account.
 *
 * Every number (rates, caps, multipliers, thresholds, divisor, rounding) comes from the contract's fee rule snapshot.
 * Party types are only ids + resolvers (data) — no party is named here.
 */
import { BP_SCALE_BIG, formatWon } from "@/lib/money";
import { ApiError } from "../errors";
import type { AccountKind, FeeCollectedFrom, FeeDealKind, FeePropertyClass, FeeSide, PartyResolver, RoundingMode } from "../db/generated/enums";
import { RESOLVER_ACCOUNT_KIND } from "./accounts";
import { applyRounding, type RoundingRule } from "./rounding";
import { splitAmount } from "./split";
import { PAYER_SIDES } from "./validate";

const B = (n: number | bigint | string) => BigInt(n);
const ZERO = B(0);

// ───────────────────────────── snapshot shape (contracts.fee_rule_snapshot) ─────────────────────────────

export interface SnapshotBracket {
  id?: string;
  propertyClass: FeePropertyClass;
  dealKind: FeeDealKind;
  minAmount: number;
  maxAmount: number | null;
  rateBp: number;
  capAmount: number | null;
  /** absent in snapshots taken before 2026-12-05 → false */
  negotiable?: boolean;
  note?: string | null;
}

export interface FeeSnapshot {
  version: number;
  brackets: SnapshotBracket[];
  rentFormula: { monthlyMultiplier: number; fallbackMultiplier: number; fallbackThreshold: number; annualRentDivisor?: number };
  splits: { dealKind: FeeDealKind; payerSide: FeeSide; partyTypeId: string; ratioBp: number }[];
  rounding: { mode: RoundingMode; unit: number };
  remainderPartyTypeId: string;
  /** absent in snapshots taken before 2026-12-05 (owner decision) → "HOLD" (shares stay UNRESOLVED) */
  unresolvedShareTo?: "REMAINDER_PARTY" | "HOLD";
  partyTypes: Record<string, { code: string; nameKo?: string; resolver: string }>;
}

/** fee_splits.note of a share kept by the remainder party because its party type had no resolvable payee */
export const UNRESOLVED_TO_PLATFORM = "UNRESOLVED_TO_PLATFORM";

/** The snapshot's rule for shares without a resolvable payee (legacy snapshots: HOLD). */
export function unresolvedShareRule(s: Pick<FeeSnapshot, "unresolvedShareTo">): "REMAINDER_PARTY" | "HOLD" {
  return s.unresolvedShareTo === "REMAINDER_PARTY" ? "REMAINDER_PARTY" : "HOLD";
}

// ───────────────────────────── formatting (Korean explanation) ─────────────────────────────

export const won = (v: bigint | number) => formatWon(v).replace("₩", "") + "원";

/** 40 → "0.4%", 5 → "0.05%", 125 → "1.25%" (integer arithmetic only) */
export function pct(bp: number): string {
  const whole = Math.trunc(bp / 100);
  const frac = String(bp % 100).padStart(2, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}%` : `${whole}%`;
}

const CLASS_KO: Record<FeePropertyClass, string> = { HOUSING: "주택", OFFICETEL: "오피스텔(주거용 요건 충족)", OTHER: "그 외(토지·상가·숙박시설·오피스텔 등)" };
const DEAL_KO: Record<FeeDealKind, string> = { SALE: "매매·교환", LEASE: "임대차" };
export const SIDE_KO: Record<FeeSide, string> = { TENANT: "임차인 측", LANDLORD: "임대인 측", BUYER: "매수인 측", SELLER: "매도인 측", AD_FEE: "광고료" };

// ───────────────────────────── property class ─────────────────────────────

const HOUSING_OBJ = new Set(["APT", "HOUSE", "MULTIPLEX", "MULTI_HOUSEHOLD"]);
/** 숙박시설 is not housing → 그 외 (주택 외 중개대상물) */
const OTHER_OBJ = new Set(["SHOP", "ACCOMMODATION", "LAND"]);
const HOUSING_PTYPE = new Set(["apt", "house"]);
const OTHER_PTYPE = new Set(["shop", "accommodation", "land"]);

export interface PropertyFacts {
  objType: string | null;
  ptype: string | null;
}

/** true when the listing is an officetel (중개대상물 종류 first, then the listing type). */
export function isOfficetel(f: PropertyFacts): boolean {
  return f.objType ? f.objType === "OFFICETEL" : f.ptype === "officetel";
}

/**
 * 중개대상물 종류 (objType, legal item) → fee property class; falls back to the listing type (ptype).
 * Officetel → OFFICETEL only when the broker confirmed the residential requirements (`officetelQualified === true`),
 * otherwise OTHER. null when neither objType nor ptype is known.
 */
export function resolvePropertyClass(f: PropertyFacts, officetelQualified: boolean | null): FeePropertyClass | null {
  if (isOfficetel(f)) return officetelQualified === true ? "OFFICETEL" : "OTHER";
  if (f.objType) return HOUSING_OBJ.has(f.objType) ? "HOUSING" : OTHER_OBJ.has(f.objType) ? "OTHER" : null;
  if (f.ptype) return HOUSING_PTYPE.has(f.ptype) ? "HOUSING" : OTHER_PTYPE.has(f.ptype) ? "OTHER" : null;
  return null;
}

/** Default suggestion for `officetelQualified` (the broker must still confirm): areaM2 ≤ version's officetelMaxAreaM2. */
export function suggestOfficetelQualified(areaM2: string | null, maxAreaM2: number | null | undefined): boolean | null {
  if (areaM2 === null || maxAreaM2 === null || maxAreaM2 === undefined) return null;
  // decimal string compare without floats: "84.99" vs 85 → compare hundredths
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(areaM2.trim());
  if (!m) return null;
  const hundredths = B(m[1]!) * B(100) + B((m[2] ?? "").padEnd(2, "0") || "0");
  return hundredths <= B(maxAreaM2) * B(100);
}

/** Which sides pay the fee. */
export function paySidesOf(dealKind: FeeDealKind, from: FeeCollectedFrom): FeeSide[] {
  const sides = PAYER_SIDES[dealKind];
  if (from === "BOTH") return [...sides];
  if (!sides.includes(from as FeeSide)) throw new ApiError(400, "FEE_COLLECTED_FROM_INVALID", "수수료를 내는 쪽이 거래 종류와 맞지 않습니다.", { dealKind, feeCollectedFrom: from });
  return [from as FeeSide];
}

// ───────────────────────────── transaction amount ─────────────────────────────

export interface TransactionInput {
  dealKind: FeeDealKind;
  deposit: bigint | null;
  monthlyRent: bigint | null;
  /** 연세 — alternative to monthlyRent */
  annualRent: bigint | null;
  salePrice: bigint | null;
}

export interface TransactionResult {
  amount: bigint;
  basis: {
    kind: "SALE" | "LEASE";
    salePrice?: bigint;
    deposit?: bigint;
    /** monthly rent used (given, or converted from annual rent) */
    monthlyRent?: bigint;
    annualRent?: bigint;
    annualRentDivisor?: number;
    multiplier?: number;
    /** true when the ×fallbackMultiplier rule was applied */
    fallbackApplied?: boolean;
    fallbackThreshold?: bigint;
  };
  lines: string[];
}

/**
 * SALE: 매매가. LEASE: 보증금 + 월세 × monthlyMultiplier; if that is < fallbackThreshold → 보증금 + 월세 × fallbackMultiplier.
 * 연세: 월세 = floor(연세 / annualRentDivisor) (원 미만 절사) before the formula.
 */
export function computeTransactionAmount(s: Pick<FeeSnapshot, "rentFormula">, t: TransactionInput): TransactionResult {
  if (t.dealKind === "SALE") {
    if (t.salePrice === null) throw new ApiError(400, "CONTRACT_FIELDS_REQUIRED", "매매가가 없습니다.", { missing: ["salePrice"] });
    return { amount: t.salePrice, basis: { kind: "SALE", salePrice: t.salePrice }, lines: [`거래금액: 매매가 ${won(t.salePrice)}`] };
  }
  if (t.deposit === null) throw new ApiError(400, "CONTRACT_FIELDS_REQUIRED", "보증금이 없습니다.", { missing: ["deposit"] });
  if (t.monthlyRent !== null && t.annualRent !== null) throw new ApiError(400, "RENT_BOTH_GIVEN", "월세와 연세 중 하나만 입력하세요.");
  const f = s.rentFormula;
  const lines: string[] = [];
  let monthly = t.monthlyRent ?? ZERO;
  const basis: TransactionResult["basis"] = { kind: "LEASE", deposit: t.deposit };
  if (t.annualRent !== null) {
    const div = f.annualRentDivisor;
    if (!div || !Number.isSafeInteger(div) || div < 1) throw new ApiError(422, "ANNUAL_RENT_NOT_SUPPORTED", "이 수수료 규칙 버전에는 연세 환산 기준이 없습니다.");
    monthly = t.annualRent / B(div); // BigInt division = floor for non-negative values
    basis.annualRent = t.annualRent;
    basis.annualRentDivisor = div;
    lines.push(`연세 ${won(t.annualRent)} ÷ ${div} = 월세 ${won(monthly)} (원 미만 절사)`);
  }
  basis.monthlyRent = monthly;
  if (monthly === ZERO) {
    basis.multiplier = 0;
    lines.push(`거래금액: 보증금 ${won(t.deposit)} (월세 없음)`);
    return { amount: t.deposit, basis, lines };
  }
  const threshold = B(f.fallbackThreshold);
  const primary = t.deposit + monthly * B(f.monthlyMultiplier);
  if (primary >= threshold) {
    basis.multiplier = f.monthlyMultiplier;
    basis.fallbackApplied = false;
    lines.push(`거래금액: 보증금 ${won(t.deposit)} + 월세 ${won(monthly)} × ${f.monthlyMultiplier} = ${won(primary)}`);
    return { amount: primary, basis, lines };
  }
  const fallback = t.deposit + monthly * B(f.fallbackMultiplier);
  basis.multiplier = f.fallbackMultiplier;
  basis.fallbackApplied = true;
  basis.fallbackThreshold = threshold;
  lines.push(`보증금 ${won(t.deposit)} + 월세 ${won(monthly)} × ${f.monthlyMultiplier} = ${won(primary)} → ${won(threshold)} 미만이므로 × ${f.fallbackMultiplier} 적용`);
  lines.push(`거래금액: 보증금 ${won(t.deposit)} + 월세 ${won(monthly)} × ${f.fallbackMultiplier} = ${won(fallback)}`);
  return { amount: fallback, basis, lines };
}

// ───────────────────────────── bracket / fee ─────────────────────────────

/** min ≤ amount < max (max null = open) inside (propertyClass, dealKind). */
export function findBracket(brackets: readonly SnapshotBracket[], propertyClass: FeePropertyClass, dealKind: FeeDealKind, amount: bigint): SnapshotBracket | null {
  return (
    brackets.find((b) => b.propertyClass === propertyClass && b.dealKind === dealKind && amount >= B(b.minAmount) && (b.maxAmount === null || amount < B(b.maxAmount))) ?? null
  );
}

function bracketLabel(b: SnapshotBracket): string {
  const range = b.maxAmount === null ? `${won(b.minAmount)} 이상` : b.minAmount === 0 ? `${won(b.maxAmount)} 미만` : `${won(b.minAmount)} 이상 ~ ${won(b.maxAmount)} 미만`;
  const cap = b.capAmount === null ? "한도 없음" : `한도액 ${won(b.capAmount)}`;
  return `${CLASS_KO[b.propertyClass]} ${DEAL_KO[b.dealKind]} ${range}: 상한요율 ${pct(b.rateBp)}${b.negotiable ? "(협의 이내)" : ""}, ${cap}`;
}

export interface FeeInput extends TransactionInput {
  propertyClass: FeePropertyClass;
  paySides: FeeSide[];
  /** agreed rate per side (bp) — required for negotiable brackets, optional (≤ max) otherwise */
  agreedRateBp: Partial<Record<FeeSide, number>>;
  /** broker charges VAT on top (display only); vatBp from settings tax.vat.bp at confirm */
  brokerVatBp: number | null;
  /** manual fee per side (contract override feeAmounts) — replaces the computed fee */
  manualFees?: Partial<Record<FeeSide, bigint>>;
  /**
   * 참고용 계산 (ad-fee contracts, owner decision 2026-12-12): the fee is only a reference for the broker, so a negotiable
   * bracket without an agreed rate is computed at the bracket maximum ("상한 기준 참고") instead of throwing
   * AGREED_RATE_REQUIRED. An agreed rate above the maximum is still an input error.
   */
  reference?: boolean;
}

export interface SideFee {
  side: FeeSide;
  status: "OK" | "BRACKET_MISSING";
  source: "RULES" | "OVERRIDE";
  transactionAmount: bigint;
  bracket: SnapshotBracket | null;
  maxRateBp: number | null;
  agreedRateBp: number | null;
  rateAppliedBp: number | null;
  capAmount: bigint | null;
  capApplied: boolean;
  /** fee before cap (rounded) */
  rawFee: bigint | null;
  /** fee EXCLUDING VAT — the amount that is split */
  fee: bigint;
  /** VAT charged on top by the broker (display only) */
  vatAmount: bigint | null;
  /** reference calculation of a negotiable bracket without an agreed rate: computed at the bracket maximum */
  atMaxReference: boolean;
  lines: string[];
}

export interface BrokerageFeeResult {
  propertyClass: FeePropertyClass;
  transaction: TransactionResult;
  sides: SideFee[];
}

/**
 * Brokerage fee per paying side. Throws 422 AGREED_RATE_REQUIRED (negotiable bracket without an agreed rate for a
 * paying side) / AGREED_RATE_EXCEEDS_MAX (agreed rate above the bracket maximum). A side with a manual fee (override)
 * skips both checks. No bracket → status BRACKET_MISSING with fee 0 (the operator sets an override fee).
 */
export function computeBrokerageFee(s: FeeSnapshot, input: FeeInput): BrokerageFeeResult {
  const transaction = computeTransactionAmount(s, input);
  const rounding: RoundingRule = { mode: s.rounding.mode, unit: s.rounding.unit };
  const bracket = findBracket(s.brackets, input.propertyClass, input.dealKind, transaction.amount);
  const sides: SideFee[] = input.paySides.map((side) => {
    const lines: string[] = [];
    const manual = input.manualFees?.[side];
    const agreed = input.agreedRateBp[side] ?? null;
    let out: SideFee;
    if (manual !== undefined) {
      lines.push(`운영자 예외: ${SIDE_KO[side]} 중개보수 ${won(manual)} (계약 건별 예외)`);
      out = {
        side, status: "OK", source: "OVERRIDE", transactionAmount: transaction.amount, bracket, maxRateBp: bracket?.rateBp ?? null, agreedRateBp: agreed,
        rateAppliedBp: null, capAmount: bracket?.capAmount != null ? B(bracket.capAmount) : null, capApplied: false, rawFee: null, fee: manual, vatAmount: null, atMaxReference: false, lines,
      };
    } else if (!bracket) {
      lines.push(`적용할 요율 구간이 없습니다 (${CLASS_KO[input.propertyClass]} ${DEAL_KO[input.dealKind]}, 거래금액 ${won(transaction.amount)}). 운영자 확인 필요`);
      out = {
        side, status: "BRACKET_MISSING", source: "RULES", transactionAmount: transaction.amount, bracket: null, maxRateBp: null, agreedRateBp: agreed,
        rateAppliedBp: null, capAmount: null, capApplied: false, rawFee: null, fee: ZERO, vatAmount: null, atMaxReference: false, lines,
      };
    } else {
      const negotiable = bracket.negotiable === true;
      const atMaxReference = agreed === null && negotiable && input.reference === true;
      if (agreed === null && negotiable && !atMaxReference)
        throw new ApiError(422, "AGREED_RATE_REQUIRED", `${SIDE_KO[side]} 합의 요율을 입력하세요 (상한 ${pct(bracket.rateBp)} 이내 협의 구간).`, { side, maxRateBp: bracket.rateBp });
      if (agreed !== null && agreed > bracket.rateBp)
        throw new ApiError(422, "AGREED_RATE_EXCEEDS_MAX", `${SIDE_KO[side]} 합의 요율 ${pct(agreed)}이 상한요율 ${pct(bracket.rateBp)}을 넘습니다.`, { side, agreedRateBp: agreed, maxRateBp: bracket.rateBp });
      const rate = agreed ?? bracket.rateBp;
      lines.push(`적용 구간: ${bracketLabel(bracket)}`);
      lines.push(
        agreed !== null
          ? `적용 요율: 합의 요율 ${pct(agreed)} (상한 ${pct(bracket.rateBp)})`
          : atMaxReference
            ? `적용 요율: 상한요율 ${pct(rate)} — 협의 구간이라 상한 기준 참고 금액입니다 (실제 요율은 고객과 정합니다)`
            : `적용 요율: 상한요율 ${pct(rate)}`,
      );
      const raw = applyRounding(transaction.amount * B(rate), rounding, BP_SCALE_BIG);
      lines.push(`산출: ${won(transaction.amount)} × ${pct(rate)} = ${won(raw)} (${roundingKo(rounding)})`);
      const cap = bracket.capAmount === null ? null : B(bracket.capAmount);
      const capApplied = cap !== null && raw > cap;
      const fee = capApplied ? cap : raw;
      if (capApplied) lines.push(`한도액 적용: ${won(cap)}`);
      out = {
        side, status: "OK", source: "RULES", transactionAmount: transaction.amount, bracket, maxRateBp: bracket.rateBp, agreedRateBp: agreed,
        rateAppliedBp: rate, capAmount: cap, capApplied, rawFee: raw, fee, vatAmount: null, atMaxReference, lines,
      };
    }
    lines.push(`${SIDE_KO[side]} 중개보수: ${won(out.fee)}${input.brokerVatBp !== null ? " (부가세 별도)" : ""}`);
    if (input.brokerVatBp !== null) {
      out.vatAmount = applyRounding(out.fee * B(input.brokerVatBp), rounding, BP_SCALE_BIG);
      lines.push(`부가세 ${pct(input.brokerVatBp)}: ${won(out.vatAmount)} — 중개보수와 별도로 받는 금액이며 배분하지 않습니다`);
    }
    if (input.reference) lines.push("참고용 계산입니다. 이 금액은 배분·지급하지 않습니다 (중개보수는 고객과 직접 정산)");
    return out;
  });
  return { propertyClass: input.propertyClass, transaction, sides };
}

/**
 * Statutory maximum fee of one paying side (max rate of the bracket, capped) — the yardstick for manual override fees.
 * null when no bracket applies (nothing to compare with). Pure.
 */
export function statutoryMaxFee(s: FeeSnapshot, input: TransactionInput & { propertyClass: FeePropertyClass }): bigint | null {
  const t = computeTransactionAmount(s, input);
  const bracket = findBracket(s.brackets, input.propertyClass, input.dealKind, t.amount);
  if (!bracket) return null;
  const raw = applyRounding(t.amount * B(bracket.rateBp), { mode: s.rounding.mode, unit: s.rounding.unit }, BP_SCALE_BIG);
  const cap = bracket.capAmount === null ? null : B(bracket.capAmount);
  return cap !== null && raw > cap ? cap : raw;
}

function roundingKo(r: RoundingRule): string {
  const unit = r.unit === 1 ? "원" : `${won(r.unit)}`;
  return r.mode === "FLOOR" ? `${unit} 단위 절사` : r.mode === "CEIL" ? `${unit} 단위 절상` : `${unit} 단위 반올림`;
}

// ───────────────────────────── split ─────────────────────────────

export interface PayeeSources {
  storeId: string | null;
  officeId: string | null;
  interpreterId: string | null;
}

export interface PayeeAccount {
  accountKind: AccountKind | null;
  accountId: string | null;
}

/** Payee account of a party type from the frozen inquiry facts (sources) and its resolver — never by party name. */
export function resolvePayee(resolver: PartyResolver | string, sources: PayeeSources): PayeeAccount {
  const kind = RESOLVER_ACCOUNT_KIND[resolver as PartyResolver];
  if (kind === null || kind === undefined || kind === "BY_PRODUCT" || kind === "EXPLICIT") return { accountKind: null, accountId: null };
  const id = resolver === "OFFICE" ? sources.officeId : resolver === "ATTRIBUTED_STORE" ? sources.storeId : resolver === "ASSIGNED_INTERPRETER" ? sources.interpreterId : null;
  return { accountKind: id ? kind : null, accountId: id ?? null };
}

export interface SplitRuleRow {
  partyTypeId: string;
  ratioBp: number;
  /** explicit payee (override row); null → resolved by `payeeOf` */
  accountKind?: AccountKind | null;
  accountId?: string | null;
}

export interface FeeShare {
  partyTypeId: string;
  ratioBp: number;
  amount: bigint;
  isRemainder: boolean;
  accountKind: AccountKind | null;
  accountId: string | null;
  /** UNRESOLVED_TO_PLATFORM when the payee could not be resolved and the snapshot rule keeps it for the remainder party */
  note: string | null;
}

export interface SplitFeeOptions {
  /** snapshot rule for shares whose payee cannot be resolved (default HOLD) */
  unresolvedShareTo?: "REMAINDER_PARTY" | "HOLD";
  /** resolver of a party type (to know whether it needs a payee account) */
  resolverOf?: (partyTypeId: string) => PartyResolver | string | undefined;
}

/**
 * Splits `fee` (VAT excluded) by `rows` with the snapshot rounding; the remainder goes to `remainderPartyTypeId`.
 * Σ amounts = fee exactly. `payeeOf(partyTypeId)` gives the frozen payee of a party type.
 * A share whose party type needs a payee account (resolver ≠ PLATFORM) but has none: with
 * `unresolvedShareTo = REMAINDER_PARTY` it is kept by the remainder party (note UNRESOLVED_TO_PLATFORM, status RETAINED,
 * party type kept for traceability); with HOLD it stays UNRESOLVED (no note).
 */
export function splitFee(
  fee: bigint,
  rows: readonly SplitRuleRow[],
  rounding: RoundingRule,
  remainderPartyTypeId: string,
  payeeOf: (partyTypeId: string) => PayeeAccount,
  opts: SplitFeeOptions = {},
): FeeShare[] {
  const parts = splitAmount(fee, rows.map((r, i) => ({ partyTypeId: r.partyTypeId, ratioBp: r.ratioBp, sort: i, row: r })), rounding, remainderPartyTypeId);
  return parts.map((p) => {
    const explicit = !p.isRemainder && "row" in p && p.row.accountId ? { accountKind: p.row.accountKind ?? null, accountId: p.row.accountId } : null;
    const payee = explicit ?? payeeOf(p.partyTypeId);
    const resolver = opts.resolverOf?.(p.partyTypeId);
    const needsPayee = resolver !== undefined && RESOLVER_ACCOUNT_KIND[resolver as PartyResolver] !== null;
    const toRemainder = needsPayee && !payee.accountId && opts.unresolvedShareTo === "REMAINDER_PARTY";
    return {
      partyTypeId: p.partyTypeId, ratioBp: p.ratioBp, amount: p.amount, isRemainder: p.isRemainder,
      accountKind: toRemainder ? null : payee.accountKind, accountId: toRemainder ? null : payee.accountId, note: toRemainder ? UNRESOLVED_TO_PLATFORM : null,
    };
  });
}

// ───────────────────────────── share status ─────────────────────────────

export type ShareStatus = "ESTIMATED" | "PAYABLE" | "IN_PAYOUT" | "PAID" | "RETAINED" | "UNRESOLVED";

/**
 * `paymentCompletedAt` is the share's settlement basis instant: the ad fee receipt date for AD_FEE shares (2026-12-12),
 * the payment completion for legacy shares (see ad-fee.ts shareBasisAt).
 * ESTIMATED: contract confirmed, basis not reached (ad fee not received / payment not completed). PAYABLE: reached, not yet in a payout.
 * IN_PAYOUT: in a PENDING monthly payout. PAID: payout paid. RETAINED: party type without payee account (resolver
 * PLATFORM, or note UNRESOLVED_TO_PLATFORM) — kept by the platform. UNRESOLVED: payee account missing (e.g. no
 * interpreter assigned) under the HOLD rule — not payable.
 */
export function shareStatus(x: { resolver: PartyResolver | string; accountId: string | null; note?: string | null; paymentCompletedAt: Date | null; payout: { status: string } | null }): ShareStatus {
  if (x.payout) return x.payout.status === "PAID" ? "PAID" : "IN_PAYOUT";
  if (!x.accountId) return RESOLVER_ACCOUNT_KIND[x.resolver as PartyResolver] === null || x.note === UNRESOLVED_TO_PLATFORM ? "RETAINED" : "UNRESOLVED";
  return x.paymentCompletedAt ? "PAYABLE" : "ESTIMATED";
}
