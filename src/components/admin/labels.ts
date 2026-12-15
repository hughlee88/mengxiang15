import { EST_FIELDS, LEGAL_FIELDS, OFFICE_FIELDS, TERMS_FIELDS } from "@/lib/listing-fields";

export const STATUS_KO: Record<string, string> = { draft: "작성 중", pending: "승인 대기", approved: "공개", hidden: "숨김", contracted: "계약 완료(비공개)" };
/** 계약 완료(비공개) / 다시 공개 — confirm texts shared by the listing editor, 매물 관리 list, contract page, inquiry detail */
export const CONTRACT_CLOSE_CONFIRM =
  "이 매물을 '계약 완료(비공개)'로 내릴까요?\n고객 화면(목록·상세·검색·찜)에서 바로 사라집니다. 승인과 번역은 그대로 남아, 나중에 '다시 공개'를 누르면 다시 승인받지 않고 공개됩니다.";
export const RELIST_CONFIRM = "이 매물을 다시 공개할까요?\n승인과 번역이 그대로 유지된 채 고객 화면에 바로 나옵니다.";
/** ADMIN approves / re-publishes a listing that has no customer-visible photo or video (owner decision 2026-12-15) */
export const NO_MEDIA_CONFIRM =
  "이 매물에는 고객 화면에 나올 사진·영상이 하나도 없습니다.\n(공인중개사가 올린 사진은 '원본 자료'에서 '매물 사진으로 등록'을 눌러야 고객 화면에 나옵니다.)\n\n[확인] 사진 없이 그대로 진행합니다.\n[취소] 돌아가서 사진을 먼저 등록합니다.";
export const REVIEW_KO: Record<string, string> = { draft: "번역 초안", reviewed: "검수 완료", published: "공개" };
export const SOURCE_KO: Record<string, string> = { original: "원문", machine: "자동 번역", human: "사람 번역" };
/** change-password screen (forced after an operator-set password, or self-service from the header) */
export const PASSWORD_PAGE = "/admin/password";

export const ROLE_KO: Record<string, string> = {
  ADMIN: "플랫폼 운영자", BROKER: "공인중개사", INTERPRETER: "통역원", STORE: "QR 매장", AGENCY: "여행사",
  ADVERTISER: "광고주", SELLER: "판매자", CUSTOMER: "고객",
};
export const SEC_KO: Record<string, string> = { rent: "임대", estate: "부동산" };

const FIELD_LABELS: Record<string, string> = { area: "지역(동)", price: "가격" };
for (const f of LEGAL_FIELDS) FIELD_LABELS[`legal.${f.key}`] = f.ko;
for (const f of TERMS_FIELDS) FIELD_LABELS[`terms.${f.key}`] = f.ko;
for (const f of OFFICE_FIELDS) FIELD_LABELS[`office.${f.key}`] = f.ko;
for (const g of Object.values(EST_FIELDS)) for (const f of g) FIELD_LABELS[`est.${f.key}`] = f.ko;

/** "legal.addr" → "소재지" (falls back to the path) */
export function fieldLabel(path: string): string {
  return FIELD_LABELS[path] ?? FIELD_LABELS[path.replace(/^(legal|terms|est)\./, "")] ?? path;
}

/* ───── 상담 관리 · QR 매장 ───── */
export const INQ_STATUS_KO: Record<string, string> = { NEW: "신규", CONTACTED: "연락", CONTRACTED: "계약", CLOSED: "종료" };
/** badge class per inquiry status */
export const INQ_STATUS_BD: Record<string, string> = { NEW: "pending", CONTACTED: "pub", CONTRACTED: "approved", CLOSED: "" };
/** status button wording (target status) */
export const INQ_TO_KO: Record<string, string> = { NEW: "신규로", CONTACTED: "연락 상태로", CONTRACTED: "계약으로", CLOSED: "종료" };
/**
 * 여행사가 직접 응대하는 여행 상품 문의 (2026-12-09): the same statuses with travel wording —
 * 상담 중 (CONTACTED) / 예약 확정 (CONTRACTED, set by recording the booking) / 성사 안 됨 (CLOSED)
 */
export const TOUR_STATUS_KO: Record<string, string> = { NEW: "신규", CONTACTED: "상담 중", CONTRACTED: "예약 확정", CLOSED: "종료 (성사 안 됨)" };
export const TOUR_TO_KO: Record<string, string> = { NEW: "신규로", CONTACTED: "상담 중으로", CONTRACTED: "예약 확정으로", CLOSED: "성사 안 됨 (종료)" };
/** status label of an inquiry item (travel wording for agency-handled travel inquiries) */
export const inqStatusKo = (i: { kind: string; agency?: unknown }, st: string) => (i.kind === "TOUR" && i.agency ? TOUR_STATUS_KO[st] : INQ_STATUS_KO[st]) ?? st;

/* ───── 여행 예약 실적 · 수수료 ───── */
export const BOOKING_STATUS_KO: Record<string, string> = { CONFIRMED: "예약 확정", COMPLETED: "이용 완료", CANCELLED: "취소", NO_SHOW: "노쇼" };
export const BOOKING_STATUS_BD: Record<string, string> = { CONFIRMED: "pub", COMPLETED: "approved", CANCELLED: "", NO_SHOW: "pending" };
export const COMMISSION_STATE_KO: Record<string, string> = { NONE: "납부할 수수료 없음", PAID: "완납", PROVISIONAL: "예상 (결과 입력 전)", OVERDUE: "기한 지남", UNPAID: "기한 전" };
/** 수수료 입금 상태 (owner decision 2026-12-13: partial payments) */
export const COMMISSION_PAYMENT_KO: Record<string, string> = { NONE: "납부할 수수료 없음", UNPAID: "미납", PARTIAL: "일부 입금", PAID: "완납" };
export const COMMISSION_PAYMENT_BD: Record<string, string> = { NONE: "", UNPAID: "pending", PARTIAL: "miss", PAID: "approved" };
export const COMMISSION_STATE_BD: Record<string, string> = { NONE: "", PAID: "approved", PROVISIONAL: "", OVERDUE: "miss", UNPAID: "pending" };
export const COMMISSION_BASIS_KO: Record<string, string> = { FEE_SPLIT: "상품 수수료 배분 (이용 금액 전체)", FORFEIT: "위약금 배분 (취소·노쇼로 여행사가 가진 금액)", NONE: "없음 (전액 환불)" };
export const COMMISSION_METHOD_KO: Record<string, string> = { TRANSFER: "계좌이체", CASH: "현금", OTHER: "기타" };

export const INQ_KIND_KO: Record<string, string> = {
  RENT: "임대", ESTATE: "부동산", ASK: "자문", SHOP: "쇼핑", TOUR: "여행 상품", TRAVEL: "여행 상품", AD: "제휴 상점", REPORT: "토지 보고서",
  LAND_REPORT: "토지 보고서(유료)", SELL_REQUEST: "중고 판매 요청", FIND_REQUEST: "구해 주세요", PARTNERSHIP: "제휴 문의",
};
/**
 * 상담 관리 tabs (2026-12-09 owner decision) — same groups as the server (INQUIRY_GROUPS in server/inquiries/service.ts).
 * "" = 전체.
 */
export const INQ_GROUPS = [
  { key: "", label: "전체", kinds: [] },
  { key: "estate", label: "부동산", kinds: ["RENT", "ESTATE", "LAND_REPORT"] },
  { key: "shop", label: "상품 구입 문의", kinds: ["SHOP", "FIND_REQUEST", "SELL_REQUEST"] },
  { key: "other", label: "기타 문의", kinds: ["ASK", "TOUR", "AD", "PARTNERSHIP"] },
] as const;
/** inquiry target types (SHOP / TOUR / AD) */
export const TARGET_TYPE_KO: Record<string, string> = { shop_item: "쇼핑 상품", travel_product: "여행 상품", partner: "제휴 상점", tour: "관광지" };
export const TARGET_ADMIN_URL: Record<string, string> = { shop_item: "shop-items", travel_product: "travel-products", partner: "partners", tour: "tours" };

/* ───── 콘텐츠 (쇼핑·관광지·여행 상품·제휴 상점) ───── */
export const CONTENT_SLUGS_ALL = ["shop-items", "tours", "travel-products", "partners"] as const;
export type ContentSlug = (typeof CONTENT_SLUGS_ALL)[number];
export const CONTENT_TYPE_KO: Record<string, string> = { "shop-items": "쇼핑 상품", tours: "관광지", "travel-products": "여행 상품", partners: "제휴 상점" };
export const CONTENT_ENUM_KO: Record<string, string> = { SHOP_ITEM: "쇼핑 상품", TOUR: "관광지", TRAVEL_PRODUCT: "여행 상품", PARTNER: "제휴 상점", LISTING: "매물" };
/** which content menus a role sees (the server scopes the data independently) */
export function contentSlugsFor(role: string): ContentSlug[] {
  if (role === "SELLER") return ["shop-items"];
  if (role === "AGENCY") return ["tours", "travel-products"];
  if (role === "ADVERTISER") return ["partners"];
  return [...CONTENT_SLUGS_ALL];
}
export const PROCESS_KO: Record<string, string> = { uploaded: "처리 중", processing: "처리 중", ready: "완료", failed: "실패" };
export const PROCESS_BD: Record<string, string> = { uploaded: "pending", processing: "pending", ready: "approved", failed: "miss" };
/** media.flag → Korean ("needs_trim", "failed:<CODE>") */
export function mediaFlagKo(flag: string | null, durationSec?: number | null): string | null {
  if (!flag) return null;
  if (flag === "needs_trim") return `자르기 대기${durationSec ? ` (${durationSec}초)` : ""}`;
  if (flag === "sibling_unit") return "다른 호실 자료 · 미공개";
  if (flag.startsWith("failed:")) return `처리 실패: ${flag.slice(7)}`;
  return flag;
}
export const ATTR_METHOD_KO: Record<string, string> = {
  AUTO_SINGLE: "자동 (스캔 매장 1곳)", CUSTOMER_CHOICE: "고객 선택", CUSTOMER_UNSURE: "고객 '기억 안 남' → 가장 최근 스캔 매장", ADMIN_OVERRIDE: "운영자 변경", NONE: "귀속 없음",
};
export const CONTRACT_SUB_KO: Record<string, string> = { SUBMITTED: "운영자 확인 대기", CONFIRMED: "확인 완료", REJECTED: "반려됨" };
export const CONTRACT_SUB_BD: Record<string, string> = { SUBMITTED: "pending", CONFIRMED: "approved", REJECTED: "miss" };
export const STORE_STATUS_KO: Record<string, string> = { ACTIVE: "운영 중", SUSPENDED: "일시 중지", CLOSED: "해지" };
export const STORE_STATUS_BD: Record<string, string> = { ACTIVE: "approved", SUSPENDED: "pending", CLOSED: "hidden" };
/** customer language of stored records (en: legacy inquiries made before English was removed) */
export const LANG_KO: Record<string, string> = { "zh-CN": "중국어", ko: "한국어", en: "영어(이전)" };

/** "2026. 12. 2. 오후 3:04" */
export function fmtDateTime(iso: string | null | undefined) {
  return iso ? new Date(iso).toLocaleString("ko-KR", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Seoul" }) : "";
}

/** "2026-12-02" — calendar date in Korea time (staff screens always show KST) */
export function fmtDateKst(iso: string | null | undefined) {
  return iso ? new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 10) : "";
}

/** "오후 3:04" — time of day in Korea time */
export function fmtClockKst(iso: string | number | Date) {
  return new Date(iso).toLocaleTimeString("ko-KR", { timeStyle: "short", timeZone: "Asia/Seoul" });
}

/** minutes since iso (≥ 0) */
export function minutesSince(iso: string, now = Date.now()) {
  return Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
}

/** "42분" / "3시간 5분" / "2일 4시간" */
export function elapsedKo(min: number) {
  if (min < 60) return `${min}분`;
  if (min < 24 * 60) return `${Math.floor(min / 60)}시간 ${min % 60}분`;
  return `${Math.floor(min / 1440)}일 ${Math.floor((min % 1440) / 60)}시간`;
}

/** stay summary: "30일" / "2개월(56일)" */
export function stayKo(i: { stayDays: number | null; stayMonths: number | null }) {
  if (i.stayMonths) return `${i.stayMonths}개월${i.stayDays ? ` (${i.stayDays}일)` : ""}`;
  if (i.stayDays) return `${i.stayDays}일`;
  return "";
}
