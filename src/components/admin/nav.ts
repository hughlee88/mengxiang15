/**
 * Staff navigation config (pure — unit-tested in tests/unit/admin-nav.test.ts). One list of menu items in the order
 * they have always been shown; each item knows the permission that shows it and its group. StaffShell renders:
 *  - grouped (two levels: group buttons, then the open group's links) when a role sees more than FLAT_MAX items
 *    (in practice ADMIN). Groups without a visible item are hidden.
 *  - one flat row otherwise (BROKER, INTERPRETER, STORE, AGENCY, SELLER, ADVERTISER) — unchanged from before.
 * 2026-12-09 owner request: the ADMIN row had become one long flat list (17+ items).
 */
import type { OpsTodo } from "@/server/ops/todo";
import { CONTENT_TYPE_KO, contentSlugsFor } from "./labels";

export type ShellPage =
  | "listings" | "properties" | "editor" | "upload" | "contract" | "inquiries" | "stores" | "store" | "content" | "approvals" | "agencies" | "settings"
  | "settlement" | "mysettlement" | "orders" | "commerce" | "ads" | "stats" | "commerceown" | "outbox" | "accounts" | "archive" | "password"
  | "travelbookings" | "suppliers" | "partnerchanges" | "myinfo" | "lifenews";

export type NavGroupKey = "estate" | "consult" | "content" | "partners" | "commerce" | "ops" | "mine";

export const NAV_GROUPS: readonly { key: NavGroupKey; label: string; hint: string }[] = [
  { key: "estate", label: "부동산", hint: "매물·자료·부동산 정산" },
  { key: "consult", label: "상담", hint: "상담 관리·알림 발송함" },
  { key: "content", label: "상품·콘텐츠", hint: "쇼핑·관광지·여행·제휴상점, 제주 생활 소식, 매물·콘텐츠 승인" },
  { key: "partners", label: "거래처", hint: "QR 매장·여행사·상품공급자·판매자·계정" },
  { key: "commerce", label: "주문·정산", hint: "주문·쇼핑 정산·여행사 수수료·광고비" },
  { key: "ops", label: "운영", hint: "통계·설정·원본 보관" },
  { key: "mine", label: "내 업무", hint: "내 매장·내 정산" },
];

/** at most this many items → one flat row (no groups) */
export const FLAT_MAX = 5;

/** QR 매장 사장님 accounts only ever see their own store page */
export const STORE_HOME = "/admin/store";
/** 판매자·여행사·광고주 only see their own content menus (no 매물·자료·상담) */
export const SUPPLIER_ROLES = ["SELLER", "AGENCY", "ADVERTISER"];

/** first content page of a role ("/admin/content/shop-items" …) */
export function contentHome(role: string) {
  return `/admin/content/${contentSlugsFor(role)[0] ?? "shop-items"}`;
}

export interface NavItem {
  key: string;
  label: string;
  href: string;
  /** shell pages on which this item is the current one (aria-current="page") */
  pages: readonly ShellPage[];
  group: NavGroupKey;
  /** extra description (title / screen readers) */
  title?: string;
}

interface NavUser {
  role: string;
  permissions: readonly string[];
}

/** feature flags the menu depends on (from GET /api/admin/todo); unknown (not loaded yet) = shown */
export interface NavFlags {
  stats?: boolean;
}

/** visible items of a user, in display order (same items, labels and conditions as the former flat row) */
export function navItemsFor(me: NavUser, flags: NavFlags = {}): NavItem[] {
  const p = new Set(me.permissions);
  const supplier = SUPPLIER_ROLES.includes(me.role);
  const out: (NavItem | false)[] = [
    p.has("listing:read") && { key: "listings", label: "매물 관리", href: "/admin", pages: ["listings", "properties", "editor"], group: "estate" },
    p.has("listing:raw") && { key: "upload", label: "자료 올리기", href: "/admin/upload", pages: ["upload"], group: "estate" },
    p.has("content:read") && {
      key: "content", label: supplier ? contentSlugsFor(me.role).map((x) => CONTENT_TYPE_KO[x]).join("·") : "콘텐츠", href: contentHome(me.role), pages: ["content"], group: "content",
      title: supplier ? undefined : "쇼핑 상품·관광지·여행 상품·제휴 상점",
    },
    p.has("life_news:manage") && { key: "lifenews", label: "제주 생활 소식", href: "/admin/life-news", pages: ["lifenews"], group: "content", title: "고객 화면 济州生活 소식 쓰기·숨기기·삭제" },
    p.has("content:approve") && { key: "approvals", label: "승인 대기", href: "/admin/approvals", pages: ["approvals"], group: "content", title: "매물·콘텐츠 승인 대기" },
    p.has("inquiry:read") && { key: "inquiries", label: me.role === "AGENCY" ? "예약 문의" : "상담 관리", href: "/admin/inquiries", pages: ["inquiries", "contract"], group: "consult" },
    p.has("travel_booking:read") && me.role === "AGENCY" && { key: "travelbookings-own", label: "예약 실적·수수료", href: "/admin/travel-bookings", pages: ["travelbookings"], group: "mine" },
    p.has("store:manage") && { key: "stores", label: "QR 매장", href: "/admin/stores", pages: ["stores"], group: "partners" },
    p.has("agency:manage") && { key: "agencies", label: "여행사", href: "/admin/agencies", pages: ["agencies"], group: "partners" },
    p.has("supplier:manage") && { key: "suppliers", label: "상품공급자·판매자", href: "/admin/suppliers", pages: ["suppliers"], group: "partners", title: "직접 판매자·상품 공급자" },
    p.has("store:read_own") && { key: "store", label: "내 매장", href: STORE_HOME, pages: ["store"], group: "mine" },
    p.has("settlement:manage") && { key: "settlement", label: "부동산 정산", href: "/admin/settlement", pages: ["settlement"], group: "estate" },
    p.has("settlement:read_own") && (me.role === "BROKER" || me.role === "INTERPRETER") && { key: "mysettlement", label: "내 정산", href: "/admin/settlement/mine", pages: ["mysettlement"], group: "mine" },
    p.has("partner_change:review") && { key: "partnerchanges", label: "거래처 변경 요청", href: "/admin/partner-changes", pages: ["partnerchanges"], group: "partners", title: "거래처가 요청한 사업자·계좌 정보 변경 승인" },
    p.has("user:manage") && { key: "accounts", label: "사무소·직원 계정", href: "/admin/accounts", pages: ["accounts"], group: "partners" },
    p.has("feerules:write") && { key: "settings", label: "설정", href: "/admin/settings", pages: ["settings"], group: "ops" },
    p.has("orders:manage") && { key: "orders", label: "주문", href: "/admin/orders", pages: ["orders"], group: "commerce" },
    p.has("orders:manage") && { key: "commerce", label: "쇼핑·여행 정산", href: "/admin/commerce", pages: ["commerce"], group: "commerce" },
    p.has("orders:manage") && p.has("travel_booking:supervise") && { key: "travelbookings", label: "여행사 실적·수수료", href: "/admin/travel-bookings", pages: ["travelbookings"], group: "commerce" },
    p.has("orders:manage") && { key: "ads", label: "광고비", href: "/admin/ads", pages: ["ads"], group: "commerce" },
    p.has("stats:read") && flags.stats !== false && { key: "stats", label: "통계", href: "/admin/stats", pages: ["stats"], group: "ops" },
    p.has("outbox:read") && { key: "outbox", label: "알림 발송함", href: "/admin/outbox", pages: ["outbox"], group: "consult" },
    p.has("archive:manage") && { key: "archive", label: "원본 보관", href: "/admin/archive", pages: ["archive"], group: "ops" },
    p.has("partner_info:request_own") && { key: "myinfo", label: "내 정보", href: "/admin/my-info", pages: ["myinfo"], group: "mine", title: "사업자·계좌 정보 확인과 변경 요청" },
    p.has("commerce:settlement_own") && { key: "commerceown", label: "내 정산", href: "/admin/commerce/own", pages: ["commerceown"], group: "mine" },
  ];
  return out.filter((x): x is NavItem => !!x);
}

export interface NavGroupView {
  key: NavGroupKey;
  label: string;
  hint: string;
  items: NavItem[];
  /** the current page is in this group */
  current: boolean;
  /** 할 일 count of this group's screens (ADMIN; 0 = nothing to do) */
  badge: number;
}

export type NavModel = { mode: "flat"; items: NavItem[] } | { mode: "grouped"; groups: NavGroupView[]; openKey: NavGroupKey };

/** flat row for small menus; otherwise the non-empty groups in NAV_GROUPS order, the current page's group open */
export function navModel(me: NavUser, current: ShellPage, todo: OpsTodo | null = null): NavModel {
  const items = navItemsFor(me, todo?.flags);
  if (items.length <= FLAT_MAX) return { mode: "flat", items };
  const badges = navBadges(todo);
  const groups = NAV_GROUPS.map((g) => {
    const gi = items.filter((i) => i.group === g.key);
    return { ...g, items: gi, current: gi.some((i) => i.pages.includes(current)), badge: gi.reduce((a, i) => a + (badges[i.href] ?? 0), 0) };
  }).filter((g) => g.items.length > 0);
  return { mode: "grouped", groups, openKey: (groups.find((g) => g.current) ?? groups[0]!).key };
}

export const isCurrent = (i: NavItem, current: ShellPage) => i.pages.includes(current);

// ───────────────────────────── 오늘 할 일 (ADMIN) ─────────────────────────────

export interface TodoItem {
  key: string;
  label: string;
  count: number;
  /** money left (원), when the item is about money */
  amount?: number;
  /** extra short note ("기한 지남 2건") */
  note?: string;
  href: string;
}

/** the 오늘 할 일 rows, in a fixed order (zero counts included — the panel hides them) */
export function todoItems(t: OpsTodo): TodoItem[] {
  return [
    { key: "approvals", label: "승인 대기 콘텐츠·매물", count: t.approvals, href: "/admin/approvals" },
    { key: "inquiries", label: "미응답 문의", count: t.inquiriesOverdue, note: `${t.reminderMinutes}분 넘게 첫 연락 없음`, href: "/admin/inquiries" },
    { key: "contracts", label: "계약 확인 대기", count: t.contractsToConfirm, note: "상담 관리에서 ‘운영자 확인 대기’ 표시", href: "/admin/inquiries" },
    { key: "adfee", label: "광고료 미수", count: t.adFeeUnpaid.count, amount: t.adFeeUnpaid.remaining, href: "/admin/settlement" },
    {
      key: "travel", label: "여행사 수수료 미납", count: t.travelCommission.unpaid, amount: t.travelCommission.unpaidAmount,
      note: t.travelCommission.overdue ? `기한 지남 ${t.travelCommission.overdue}건` : undefined, href: "/admin/travel-bookings",
    },
    { key: "payout-estate", label: "지급할 부동산 정산", count: t.payouts.estate.count, amount: t.payouts.estate.amount, href: "/admin/settlement" },
    { key: "payout-commerce", label: "지급할 쇼핑·여행 정산", count: t.payouts.commerce.count, amount: t.payouts.commerce.amount, href: "/admin/commerce" },
    { key: "partner-changes", label: "거래처 변경 요청", count: t.partnerChanges ?? 0, note: "사업자·계좌 정보 변경 승인 대기", href: "/admin/partner-changes" },
  ];
}

/** 할 일 count per menu link (href → Σ counts); empty while not loaded */
export function navBadges(t: OpsTodo | null): Record<string, number> {
  const out: Record<string, number> = {};
  if (!t) return out;
  for (const i of todoItems(t)) out[i.href] = (out[i.href] ?? 0) + i.count;
  return out;
}
