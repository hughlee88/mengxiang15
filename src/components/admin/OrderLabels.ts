/** Korean labels + small helpers for the commerce screens (주문 · 쇼핑·여행 정산 · 광고비 · 내 정산 · 통계). */
import { formatWon } from "@/lib/money";

export const ORDER_STATUS_KO: Record<string, string> = {
  PENDING_PAYMENT: "결제 대기",
  PAID: "결제 완료 · 이행 대기",
  FULFILLED: "이행 완료",
  CLOSED: "종료",
  CANCELLED: "취소",
  REFUNDED: "전액 환불",
  PARTIALLY_REFUNDED: "부분 환불",
};
export const ORDER_STATUS_BD: Record<string, string> = {
  PENDING_PAYMENT: "pending", PAID: "mt", FULFILLED: "approved", CLOSED: "", CANCELLED: "hidden", REFUNDED: "miss", PARTIALLY_REFUNDED: "miss",
};
export const ORDER_KIND_KO: Record<string, string> = { SHOP: "쇼핑", TRAVEL: "여행" };
export const CATEGORY_KO: Record<string, string> = { LUXURY: "명품", LIVING: "생활용품", BEAUTY: "화장품·건강보조식품", SPECIAL: "SPECIAL OFFER", TRAVEL: "여행 상품" };
export const PAY_METHOD_KO: Record<string, string> = { CASH: "현금", TRANSFER: "계좌이체", WECHAT: "위챗페이", ALIPAY: "알리페이", OTHER: "기타" };
export const PAY_METHODS = ["TRANSFER", "CASH", "WECHAT", "ALIPAY", "OTHER"] as const;
export const SELLER_TYPE_KO: Record<string, string> = { PLATFORM: "플랫폼 직접 판매", SELLER: "판매자", AGENCY: "여행사" };
export const SPLIT_KIND_KO: Record<string, string> = { ORIGINAL: "최초", ADJUSTMENT: "조정(환불)" };
export const STATEMENT_STATUS_KO: Record<string, string> = { PREVIEW: "미리보기 (결산 전)", CONFIRMED: "확정 · 지급 대기", CARRIED: "이월 (차감 잔액)", PAID: "지급 완료" };
export const STATEMENT_STATUS_BD: Record<string, string> = { PREVIEW: "pending", CONFIRMED: "mt", CARRIED: "miss", PAID: "approved" };
export const PAYOUT_STATUS_KO: Record<string, string> = { PENDING: "지급 대기", PAID: "지급 완료" };
export const INVOICE_STATUS_KO: Record<string, string> = { ISSUED: "청구 · 입금 대기", PAID: "입금 완료", VOID: "취소" };
export const INVOICE_STATUS_BD: Record<string, string> = { ISSUED: "pending", PAID: "approved", VOID: "hidden" };
export const RULE_CODE_KO: Record<string, string> = {
  TRAVEL_TIER: "여행 취소 규정",
  TRAVEL_AFTER_SERVICE: "이용일 경과",
  SHOP_BEFORE_RECEIPT: "수령 전 취소",
  SHOP_SAME_DAY_UNOPENED: "수령 당일 미개봉 반품",
  SHOP_NOT_REFUNDABLE: "환불 불가",
  ADMIN_OVERRIDE: "운영자 예외 처리",
  UNPAID: "결제 전 취소",
  NO_POLICY: "규정 없음",
};

export const won = (v: number | null | undefined) => (v === null || v === undefined ? "—" : formatWon(v));

/** bp → "50%" / "전액" / "환불 없음" */
export function refundBpKo(bp: number) {
  if (bp >= 10000) return "전액 환불";
  if (bp <= 0) return "환불 없음";
  return `${bp / 100}% 환불`;
}

interface TravelTier { minDaysBefore: number; refundBp: number }
interface ShopRule { fullRefundSameDayUnopened: boolean; beforeReceipt: "full" | "none"; otherwise?: string }
export interface RefundPolicyView { kind: "TRAVEL" | "SHOP"; effectiveFrom?: string; value: unknown }

/** the order's refund policy snapshot in plain Korean (one line per rule) */
export function refundPolicyLines(p: RefundPolicyView | null | undefined): string[] {
  if (!p) return ["환불 규정 스냅샷이 없는 주문입니다. 취소는 운영자 예외 처리로만 할 수 있습니다."];
  if (p.kind === "TRAVEL") {
    const tiers = [...((p.value as TravelTier[]) ?? [])].sort((a, b) => b.minDaysBefore - a.minDaysBefore);
    const lines: string[] = [];
    tiers.forEach((t, i) => {
      const upper = i > 0 ? tiers[i - 1]!.minDaysBefore - 1 : null;
      const when =
        t.minDaysBefore === 0 && upper === 0 ? "이용일 당일 취소"
        : upper === null ? (t.minDaysBefore === 0 ? "이용일 당일 또는 그 전 취소" : `이용일 ${t.minDaysBefore}일 전 또는 그보다 일찍 취소`)
        : upper === t.minDaysBefore ? (t.minDaysBefore === 0 ? "이용일 당일 취소" : `이용일 ${t.minDaysBefore}일 전 취소`)
        : `이용일 ${upper}~${t.minDaysBefore}일 전 취소`;
      lines.push(`${when}: ${refundBpKo(t.refundBp)}`);
    });
    lines.push("이용일이 지난 뒤: 취소할 수 없음 (운영자 예외 처리만 가능)");
    lines.push("날짜는 한국 시간 달력일 기준입니다 (예: 전날 23:59 = 1일 전, 당일 00:00 = 당일).");
    return lines;
  }
  const r = (p.value ?? {}) as ShopRule;
  return [
    `고객 수령 전 취소: ${r.beforeReceipt === "full" ? "전액 환불" : "취소할 수 없음"}`,
    r.fullRefundSameDayUnopened ? "수령 당일(한국 시간) 미개봉 반품: 전액 환불" : "수령 후 반품: 환불 없음",
    "그 밖의 경우(수령 다음 날 이후, 개봉한 상품): 환불할 수 없음 (운영자 예외 처리만 가능)",
  ];
}

/** "2026-12-02T15:04" (KST) for <input type="datetime-local"> */
export function kstLocalInput(d = new Date()) {
  return new Date(d.getTime() + 9 * 3_600_000).toISOString().slice(0, 16);
}
/** datetime-local value (KST) → ISO with offset */
export const kstLocalToIso = (v: string) => (v ? new Date(`${v}:00+09:00`).toISOString() : undefined);
export const kstToday = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
export const kstMonth = () => kstToday().slice(0, 7);
export function addMonths(ym: string, n: number) {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}
/** last calendar day of YYYY-MM as YYYY-MM-DD */
export function monthEnd(ym: string) {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
}
/** won input: digits only → number | null */
export function parseWon(v: string): number | null {
  const s = v.replace(/[,\s₩원]/g, "");
  return /^\d{1,15}$/.test(s) ? Number(s) : null;
}
