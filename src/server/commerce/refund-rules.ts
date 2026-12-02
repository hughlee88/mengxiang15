/**
 * Refund / cancellation rules (owner decisions 2026-12-05; legal review pending). Pure. The rule VALUES are settings
 * (refund.travel.tiers / refund.shop) copied into the order at creation (orders.refund_policy_snapshot) — nothing here
 * is a business number.
 *
 *  - TRAVEL: daysBefore = KST calendar date of the service − KST calendar date of the cancellation request. The tier
 *    with the largest minDaysBefore ≤ daysBefore applies (e.g. 23:59 KST the day before → 1 day; 00:00 KST of the
 *    service day → 0 days). After the service date (daysBefore < 0) → not cancellable.
 *  - SHOP: before receipt → `beforeReceipt` ("full" | "none"). After receipt: full refund only when requested on the
 *    KST day of receipt AND the returned item is unopened (staff records it); otherwise not cancellable.
 *  - ADMIN may override with a reason (recorded as ADMIN_OVERRIDE with the evaluation it replaced).
 */
import { BP_SCALE } from "@/lib/money";

const DAY_MS = 86_400_000;
/** KST offset — a property of the Asia/Seoul time zone (no DST), not a business value */
const KST_OFFSET_MS = 9 * 3_600_000;

export interface TravelTier {
  minDaysBefore: number;
  refundBp: number;
}
export interface ShopRefundRule {
  fullRefundSameDayUnopened: boolean;
  otherwise: "none";
  beforeReceipt: "full" | "none";
}

/** orders.refund_policy_snapshot */
export type RefundPolicySnapshot =
  | { kind: "TRAVEL"; settingKey: "refund.travel.tiers"; settingId: string; effectiveFrom: string; value: TravelTier[] }
  | { kind: "SHOP"; settingKey: "refund.shop"; settingId: string; effectiveFrom: string; value: ShopRefundRule };

export type RefundRuleCode = "TRAVEL_TIER" | "TRAVEL_AFTER_SERVICE" | "SHOP_BEFORE_RECEIPT" | "SHOP_SAME_DAY_UNOPENED" | "SHOP_NOT_REFUNDABLE";

export interface RefundEvaluation {
  ruleCode: RefundRuleCode;
  cancellable: boolean;
  refundBp: number;
  /** travel */
  daysBefore?: number;
  tier?: TravelTier | null;
  /** shop */
  received?: boolean;
  sameDay?: boolean;
  unopened?: boolean | null;
  /** Korean explanation for the operator */
  note: string;
}

/** KST calendar day number of an instant */
export function kstDay(d: Date): number {
  return Math.floor((d.getTime() + KST_OFFSET_MS) / DAY_MS);
}

/** calendar day number of a @db.Date value (stored as UTC midnight of the date) */
export function dateDay(d: Date): number {
  return Math.floor(d.getTime() / DAY_MS);
}

/** travel: the KST calendar date of `at` is after the service date (the service day itself has not passed yet) */
export function serviceDatePassed(serviceDate: Date, at: Date): boolean {
  return kstDay(at) > dateDay(serviceDate);
}

/** YYYY-MM of a @db.Date service date (a KST calendar date stored as UTC midnight) */
export function serviceMonth(serviceDate: Date): string {
  return serviceDate.toISOString().slice(0, 7);
}

export function evaluateTravel(tiers: readonly TravelTier[], serviceDate: Date, requestedAt: Date): RefundEvaluation {
  const daysBefore = dateDay(serviceDate) - kstDay(requestedAt);
  if (daysBefore < 0) return { ruleCode: "TRAVEL_AFTER_SERVICE", cancellable: false, refundBp: 0, daysBefore, tier: null, note: "이용일이 지나 취소할 수 없습니다 (운영자 예외 처리만 가능)." };
  const tier = [...tiers].sort((a, b) => b.minDaysBefore - a.minDaysBefore).find((t) => daysBefore >= t.minDaysBefore) ?? null;
  const refundBp = tier?.refundBp ?? 0;
  return {
    ruleCode: "TRAVEL_TIER", cancellable: true, refundBp, daysBefore, tier,
    note: `이용일 ${daysBefore}일 전 취소 (한국 시간 달력일) → ${refundBp === BP_SCALE ? "전액 환불" : refundBp === 0 ? "환불 없음" : `${refundBp / 100}% 환불`}`,
  };
}

export function evaluateShop(rule: ShopRefundRule, fulfilledAt: Date | null, requestedAt: Date, unopened: boolean | null | undefined): RefundEvaluation {
  if (!fulfilledAt || requestedAt.getTime() < fulfilledAt.getTime()) {
    const full = rule.beforeReceipt === "full";
    return { ruleCode: full ? "SHOP_BEFORE_RECEIPT" : "SHOP_NOT_REFUNDABLE", cancellable: full, refundBp: full ? BP_SCALE : 0, received: false, unopened: unopened ?? null, note: full ? "수령 전 취소 → 전액 환불" : "수령 전 취소 불가 규칙" };
  }
  const sameDay = kstDay(fulfilledAt) === kstDay(requestedAt);
  if (rule.fullRefundSameDayUnopened && sameDay && unopened === true)
    return { ruleCode: "SHOP_SAME_DAY_UNOPENED", cancellable: true, refundBp: BP_SCALE, received: true, sameDay, unopened: true, note: "수령 당일 미개봉 반품 → 전액 환불" };
  return {
    ruleCode: "SHOP_NOT_REFUNDABLE", cancellable: false, refundBp: 0, received: true, sameDay, unopened: unopened ?? null,
    note: !sameDay ? "수령일이 지나 취소할 수 없습니다 (운영자 예외 처리만 가능)." : "개봉한 상품은 취소할 수 없습니다 (운영자 예외 처리만 가능).",
  };
}
