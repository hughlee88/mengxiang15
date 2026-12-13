/**
 * 여행사 직접 수납 예약 — pure rules (no DB). Owner decisions 2026-12-09:
 *  - the customer prepays the FULL trip price to the agency at 예약 확정
 *  - cancellation refund by KST calendar days between the cancellation date and the service date, from the booking's
 *    policy snapshot (setting travel.booking.policy; initial ≥3 days → 100%, 1–2 days → 50%, same day → 0%); no-show →
 *    no refund. Cancellation after the service date is not a cancellation (use no-show).
 *  - commission the agency owes the platform:
 *      · completed trip (and a confirmed one, provisionally): every non-agency line of the frozen product fee split of the
 *        full price (platform fee + VAT on it when the platform party type has vatOnFee + other parties, e.g. QR store)
 *      · cancellation / no-show: the forfeited (kept) amount is split platform forfeitPlatformBp (initial 50%) / agency
 *        rest, VAT on the platform share exactly like vatOnFee works for normal fees (VAT on top, taken from the
 *        agency's part; fee + VAT capped at the kept amount)
 *  - due date: completed / no-show / confirmed → service date + 1; cancellation → cancellation date + 1; nothing kept
 *    (full refund) → commission 0, nothing due
 * The engine knows no party names: lines come from src/server/commerce/split.ts with the booking's snapshot.
 */
import { ApiError } from "../errors";
import { computeCommerceSplit, refundOf, type CommerceSnapshot, type SplitLine } from "../commerce/split";

const ZERO = BigInt(0);
const DAY_MS = 86_400_000;
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

export type TravelBookingStatusValue = "CONFIRMED" | "COMPLETED" | "CANCELLED" | "NO_SHOW";

export interface RefundTier {
  minDaysBefore: number;
  refundBp: number;
}

export interface TravelPolicy {
  tiers: RefundTier[];
  /** platform share (bp) of the amount kept because of a cancellation / no-show */
  forfeitPlatformBp: number;
}

/** travel_bookings.policy_snapshot */
export interface TravelPolicySnapshot extends TravelPolicy {
  settingId: string;
  effectiveFrom: string;
}

export function isYmd(v: unknown): v is string {
  return typeof v === "string" && YMD_RE.test(v) && !Number.isNaN(Date.parse(v + "T00:00:00Z")) && new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v;
}

/** KST calendar date of an instant ("2026-12-09") */
export function kstYmd(d: Date): string {
  return new Date(d.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
}

export function addDaysYmd(ymd: string, days: number): string {
  return new Date(Date.parse(ymd + "T00:00:00Z") + days * DAY_MS).toISOString().slice(0, 10);
}

/** whole calendar days from `from` to `to` (to − from) */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / DAY_MS);
}

/** tier for `daysBefore` (≥ 0): the one with the largest minDaysBefore ≤ daysBefore */
export function refundTierFor(policy: TravelPolicy, daysBefore: number): RefundTier {
  if (!Number.isInteger(daysBefore) || daysBefore < 0) throw new RangeError("daysBefore must be a non-negative integer");
  const t = [...policy.tiers].sort((a, b) => b.minDaysBefore - a.minDaysBefore).find((x) => x.minDaysBefore <= daysBefore);
  if (!t) throw new RangeError("policy has no tier for day 0");
  return t;
}

export interface RefundResult {
  daysBefore: number;
  refundBp: number;
  refund: bigint;
  kept: bigint;
}

/**
 * Cancellation refund of the prepaid `amount` (cancelled on `cancelYmd`, service on `serviceYmd`, both KST dates).
 * The refund is rounded UP to the won (customer-favourable, same rule as order refunds). Throws when the cancellation
 * is after the service date (that is a no-show).
 */
export function cancellationRefund(policy: TravelPolicy, amount: bigint, cancelYmd: string, serviceYmd: string): RefundResult {
  const daysBefore = daysBetween(cancelYmd, serviceYmd);
  if (daysBefore < 0) throw new RangeError("CANCEL_AFTER_SERVICE");
  const tier = refundTierFor(policy, daysBefore);
  const refund = refundOf(amount, tier.refundBp);
  return { daysBefore, refundBp: tier.refundBp, refund, kept: amount - refund };
}

/** commission due date (KST): cancellation → cancellation date + 1; everything else → service date + 1 */
export function commissionDueDate(status: TravelBookingStatusValue, serviceYmd: string, cancelYmd?: string | null): string {
  if (status === "CANCELLED") {
    if (!cancelYmd) throw new RangeError("cancellation date required");
    return addDaysYmd(cancelYmd, 1);
  }
  return addDaysYmd(serviceYmd, 1);
}

export type CommissionBasis = "FEE_SPLIT" | "FORFEIT" | "NONE";

export interface CommissionLine {
  sort: number;
  partyTypeId: string;
  partyCode: string;
  partyName: string;
  accountKind: string | null;
  accountId: string | null;
  mode: "PCT" | "FIXED" | null;
  valueBp: number | null;
  amount: bigint;
  vatAmount: bigint;
  /** true: the agency's own remainder (not owed) */
  agency: boolean;
  capped: boolean;
  note: string | null;
}

export interface CommissionResult {
  basis: CommissionBasis;
  base: bigint;
  lines: CommissionLine[];
  /** Σ amount + VAT of the lines the agency owes the platform */
  due: bigint;
  /** what the agency finally keeps (base − due) */
  agencyNet: bigint;
}

/** the platform party type of a snapshot (resolver PLATFORM; first by snapshot order) */
export function platformPartyTypeId(snap: CommerceSnapshot): string {
  const id = Object.entries(snap.partyTypes).find(([, p]) => p.resolver === "PLATFORM")?.[0];
  if (!id) throw new ApiError(409, "NO_PLATFORM_PARTY", "이 상품의 수수료 분배에 '플랫폼' 몫이 없어 위약금 분배를 계산할 수 없습니다. 상품의 수수료 분배를 확인하세요.");
  return id;
}

/** units for FIXED rows: per-person prices count people, other units count one booking */
export function bookingQty(unit: string | null | undefined, people: number): number {
  return unit === "per_person" ? Math.max(1, people) : 1;
}

/**
 * Commission for a booking. `kept` = amount the agency keeps (completed: the full price; cancellation: amount − refund;
 * no-show: the full price). qty: bookingQty(unit, people). agencyId: the agency's own account (a row paying the agency
 * itself is never "owed").
 */
export function computeBookingCommission(
  snap: CommerceSnapshot,
  status: TravelBookingStatusValue,
  kept: bigint,
  qty: number,
  forfeitPlatformBp: number,
  agencyId: string,
): CommissionResult {
  if (typeof kept !== "bigint" || kept < ZERO) throw new RangeError("kept must be a non-negative bigint");
  if (kept === ZERO) return { basis: "NONE", base: ZERO, lines: [], due: ZERO, agencyNet: ZERO };
  const forfeit = status === "CANCELLED" || status === "NO_SHOW";
  let lines: SplitLine[];
  let useSnap = snap;
  if (forfeit) {
    const pt = platformPartyTypeId(snap);
    useSnap = {
      ...snap,
      rows: [{ partyTypeId: pt, accountKind: null, accountId: null, mode: "PCT", valueBp: forfeitPlatformBp, amountWon: null }],
      payees: [{ accountKind: null, accountId: null }],
    };
    lines = computeCommerceSplit(useSnap, kept, 1).lines;
  } else {
    lines = computeCommerceSplit(snap, kept, qty).lines;
  }
  const out: CommissionLine[] = lines.map((l) => {
    const p = useSnap.partyTypes[l.partyTypeId];
    const row = l.isSupplierRemainder ? null : useSnap.rows[l.sort];
    const ownAgency = l.isSupplierRemainder || (l.accountKind === "AGENCY" && l.accountId === agencyId);
    return {
      sort: l.sort, partyTypeId: l.partyTypeId, partyCode: p?.code ?? "", partyName: p?.nameKo ?? "", accountKind: l.accountKind, accountId: l.accountId,
      mode: l.mode, valueBp: row?.mode === "PCT" ? (row.valueBp ?? null) : null, amount: l.amount, vatAmount: l.vatAmount, agency: ownAgency, capped: l.capped, note: l.note,
    };
  });
  const due = out.filter((l) => !l.agency).reduce((a, l) => a + l.amount + l.vatAmount, ZERO);
  return { basis: forfeit ? "FORFEIT" : "FEE_SPLIT", base: kept, lines: out, due, agencyNet: kept - due };
}

export type CommissionState = "NONE" | "PAID" | "PROVISIONAL" | "OVERDUE" | "UNPAID";

/**
 * NONE: nothing owed; PAID: fully paid (Σ receipts = due); PROVISIONAL: the booking is still 예약 확정 (CONFIRMED) — the
 * commission is an estimate that becomes due only once the result (이용 완료 / 노쇼 / 취소) is recorded, so it is never
 * overdue (owner decision 2026-12-10); OVERDUE: final booking, something left to pay and today (KST) is after the due
 * date; UNPAID otherwise (incl. 일부 입금 — see commissionPayment).
 */
export function commissionState(x: { status: TravelBookingStatusValue; due: bigint; paid: bigint; dueDate: string; today: string }): CommissionState {
  if (x.due === ZERO) return "NONE";
  if (x.paid >= x.due) return "PAID";
  if (x.status === "CONFIRMED") return "PROVISIONAL";
  return x.today > x.dueDate ? "OVERDUE" : "UNPAID";
}

export type CommissionPayment = "NONE" | "UNPAID" | "PARTIAL" | "PAID";

/** 미납 (nothing received) / 일부 입금 / 완납 of a commission (owner decision 2026-12-13: partial payments); NONE: nothing due */
export function commissionPayment(due: bigint, paid: bigint): CommissionPayment {
  if (due === ZERO) return "NONE";
  if (paid >= due) return "PAID";
  return paid > ZERO ? "PARTIAL" : "UNPAID";
}

/** 결과 입력 필요: still 예약 확정 (CONFIRMED) from the day after the service date (KST) */
export function resultNeeded(x: { status: TravelBookingStatusValue; serviceDate: string; today: string }): boolean {
  return x.status === "CONFIRMED" && x.today > x.serviceDate;
}

/** human text of the policy (customer page / consent; staff screens) */
export function policyLines(policy: TravelPolicy, lang: "zh-CN" | "ko"): string[] {
  const tiers = [...policy.tiers].sort((a, b) => b.minDaysBefore - a.minDaysBefore);
  const pct = (bp: number) => `${bp / 100}%`;
  const out: string[] = [];
  tiers.forEach((t, i) => {
    const upper = i > 0 ? tiers[i - 1]!.minDaysBefore - 1 : null;
    let when: string;
    if (t.minDaysBefore === 0 && (upper === null || upper === 0)) when = lang === "ko" ? "이용 당일 취소" : "出行当天取消";
    else if (t.minDaysBefore === 0) when = lang === "ko" ? `이용 당일~${upper}일 전 취소` : `出行当天至${upper}天前取消`;
    else if (upper === null) when = lang === "ko" ? `이용일 ${t.minDaysBefore}일 전까지 취소` : `出行日${t.minDaysBefore}天前（含）取消`;
    else if (upper === t.minDaysBefore) when = lang === "ko" ? `이용일 ${t.minDaysBefore}일 전 취소` : `出行前${t.minDaysBefore}天取消`;
    else when = lang === "ko" ? `이용일 ${t.minDaysBefore}~${upper}일 전 취소` : `出行前${t.minDaysBefore}–${upper}天取消`;
    const what =
      t.refundBp >= 10000 ? (lang === "ko" ? "전액 환불" : "全额退款") : t.refundBp <= 0 ? (lang === "ko" ? "환불 없음" : "不退款") : lang === "ko" ? `${pct(t.refundBp)} 환불` : `退还${pct(t.refundBp)}`;
    out.push(`${when}: ${what}`);
  });
  out.push(lang === "ko" ? "노쇼(연락 없이 불참): 환불 없음" : "未到场（未取消且未出行）：不退款");
  return out;
}
