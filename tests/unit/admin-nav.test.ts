/**
 * Staff navigation config (src/components/admin/nav.ts) — 2026-12-09 owner request: the ADMIN menu is grouped.
 * Every role sees exactly the same items (labels, links, order) as the former flat row; ADMIN additionally sees the new
 * 상품공급자·판매자. Roles with ≤ 5 items keep one flat row; empty groups are hidden; every link is an existing page.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FLAT_MAX, NAV_GROUPS, navBadges, navItemsFor, navModel, todoItems } from "@/components/admin/nav";
import type { OpsTodo } from "@/server/ops/todo";
import { ROLE_PERMISSIONS, type Role } from "@/server/rbac/permissions";

const TODO0: OpsTodo = {
  approvals: 0, inquiriesOverdue: 0, reminderMinutes: 15, contractsToConfirm: 0, adFeeUnpaid: { count: 0, remaining: 0 },
  travelCommission: { unpaid: 0, overdue: 0, unpaidAmount: 0 }, payouts: { estate: { count: 0, amount: 0 }, commerce: { count: 0, amount: 0 } }, flags: { stats: true },
};
const me = (role: Role) => ({ role, permissions: [...ROLE_PERMISSIONS[role]] });
const labels = (role: Role) => navItemsFor(me(role)).map((i) => `${i.label} ${i.href}`);

/** the flat row before the change (StaffShell as of 2026-12-09), per role */
const BEFORE: Record<Exclude<Role, "CUSTOMER">, string[]> = {
  ADMIN: [
    "매물 관리 /admin", "자료 올리기 /admin/upload", "콘텐츠 /admin/content/shop-items", "승인 대기 /admin/approvals", "상담 관리 /admin/inquiries",
    "QR 매장 /admin/stores", "여행사 /admin/agencies", "부동산 정산 /admin/settlement", "사무소·직원 계정 /admin/accounts", "설정 /admin/settings",
    "주문 /admin/orders", "쇼핑·여행 정산 /admin/commerce", "여행사 실적·수수료 /admin/travel-bookings", "광고비 /admin/ads", "통계 /admin/stats",
    "알림 발송함 /admin/outbox", "원본 보관 /admin/archive",
  ],
  BROKER: ["매물 관리 /admin", "자료 올리기 /admin/upload", "상담 관리 /admin/inquiries", "내 정산 /admin/settlement/mine"],
  INTERPRETER: ["매물 관리 /admin", "콘텐츠 /admin/content/shop-items", "상담 관리 /admin/inquiries", "내 정산 /admin/settlement/mine"],
  STORE: ["내 매장 /admin/store"],
  AGENCY: ["관광지·여행 상품 /admin/content/tours", "예약 문의 /admin/inquiries", "예약 실적·수수료 /admin/travel-bookings", "내 정산 /admin/commerce/own"],
  SELLER: ["쇼핑 상품 /admin/content/shop-items", "내 정산 /admin/commerce/own"],
  ADVERTISER: ["제휴 상점 /admin/content/partners", "내 정산 /admin/commerce/own"],
};

describe("staff navigation", () => {
  /** 2026-12-13 거래처 변경 요청: ADMIN gets the queue, partners (STORE / BROKER / AGENCY / SELLER) get 내 정보 */
  const MY_INFO = "내 정보 /admin/my-info";
  const AFTER: Partial<Record<keyof typeof BEFORE, string[]>> = {
    // + 2026-12-13 제주 생활 소식 (상품·콘텐츠, after 콘텐츠)
    ADMIN: [...BEFORE.ADMIN.slice(0, 3), "제주 생활 소식 /admin/life-news", ...BEFORE.ADMIN.slice(3, 7), "상품공급자·판매자 /admin/suppliers", ...BEFORE.ADMIN.slice(7, 8), "거래처 변경 요청 /admin/partner-changes", ...BEFORE.ADMIN.slice(8)],
    BROKER: [...BEFORE.BROKER, MY_INFO],
    STORE: [...BEFORE.STORE, MY_INFO],
    AGENCY: [...BEFORE.AGENCY.slice(0, 3), MY_INFO, ...BEFORE.AGENCY.slice(3)],
    SELLER: [BEFORE.SELLER[0]!, MY_INFO, BEFORE.SELLER[1]!],
  };
  it.each(Object.keys(BEFORE) as (keyof typeof BEFORE)[])("%s: same items as before (+ 상품공급자·판매자, 거래처 변경 요청 / 내 정보)", (role) => {
    const expected = AFTER[role] ?? BEFORE[role];
    expect(labels(role)).toEqual(expected);
  });

  it("CUSTOMER sees nothing", () => {
    expect(navItemsFor(me("CUSTOMER"))).toEqual([]);
  });

  it("roles with ≤ 5 items: flat row; ADMIN: grouped, every item in exactly one group, empty groups hidden", () => {
    for (const role of ["BROKER", "INTERPRETER", "STORE", "AGENCY", "SELLER", "ADVERTISER"] as Role[]) {
      expect(navItemsFor(me(role)).length).toBeLessThanOrEqual(FLAT_MAX);
      expect(navModel(me(role), "content").mode).toBe("flat");
    }
    const m = navModel(me("ADMIN"), "commerce");
    expect(m.mode).toBe("grouped");
    if (m.mode !== "grouped") return;
    expect(m.groups.map((g) => [g.label, g.items.map((i) => i.label)])).toEqual([
      ["부동산", ["매물 관리", "자료 올리기", "부동산 정산"]],
      ["상담", ["상담 관리", "알림 발송함"]],
      ["상품·콘텐츠", ["콘텐츠", "제주 생활 소식", "승인 대기"]],
      ["거래처", ["QR 매장", "여행사", "상품공급자·판매자", "거래처 변경 요청", "사무소·직원 계정"]],
      ["주문·정산", ["주문", "쇼핑·여행 정산", "여행사 실적·수수료", "광고비"]],
      ["운영", ["설정", "통계", "원본 보관"]],
    ]);
    expect(m.groups.flatMap((g) => g.items).length).toBe(navItemsFor(me("ADMIN")).length);
    expect(m.groups.every((g) => g.items.length > 0)).toBe(true);
    expect(NAV_GROUPS.map((g) => g.key)).toContain("mine"); // defined, hidden for ADMIN (no own items)
  });

  it("the current page's group is open and marked; the listing editor belongs to 부동산 (매물 관리)", () => {
    const cases: [Parameters<typeof navModel>[1], string][] = [
      ["suppliers", "거래처"], ["properties", "부동산"], ["contract", "상담"], ["approvals", "상품·콘텐츠"], ["travelbookings", "주문·정산"], ["archive", "운영"], ["editor", "부동산"],
    ];
    for (const [page, group] of cases) {
      const m = navModel(me("ADMIN"), page);
      if (m.mode !== "grouped") throw new Error("grouped expected");
      expect(m.groups.find((g) => g.key === m.openKey)?.label).toBe(group);
      expect(m.groups.filter((g) => g.current).map((g) => g.label)).toEqual([group]);
    }
    expect(navItemsFor(me("BROKER")).find((i) => i.key === "listings")?.pages).toContain("editor");
    // a page without a menu item (비밀번호 변경) marks no group and opens the first
    const pw = navModel(me("ADMIN"), "password");
    if (pw.mode !== "grouped") throw new Error("grouped expected");
    expect(pw.groups.filter((g) => g.current)).toEqual([]);
    expect(pw.openKey).toBe("estate");
  });

  it("통계 is hidden only while its feature flag is known to be off", () => {
    const has = (flags?: { stats?: boolean }) => navItemsFor(me("ADMIN"), flags).some((i) => i.key === "stats");
    expect(has()).toBe(true);
    expect(has({ stats: true })).toBe(true);
    expect(has({ stats: false })).toBe(false);
    const m = navModel(me("ADMIN"), "settings", { ...TODO0, flags: { stats: false } });
    if (m.mode !== "grouped") throw new Error("grouped expected");
    expect(m.groups.find((g) => g.key === "ops")?.items.map((i) => i.label)).toEqual(["설정", "원본 보관"]);
  });

  it("오늘 할 일: rows link to existing screens; badges sum per link and per group (0 when nothing / not loaded)", () => {
    const t: OpsTodo = {
      approvals: 3, inquiriesOverdue: 2, reminderMinutes: 15, contractsToConfirm: 1, adFeeUnpaid: { count: 4, remaining: 308_000 },
      travelCommission: { unpaid: 2, overdue: 1, unpaidAmount: 50_000 },
      payouts: { estate: { count: 5, amount: 100_000 }, commerce: { count: 6, amount: 200_000 } }, partnerChanges: 2, flags: { stats: true },
    };
    const rows = todoItems(t);
    expect(rows.map((r) => [r.label, r.count, r.href])).toEqual([
      ["승인 대기 콘텐츠·매물", 3, "/admin/approvals"],
      ["미응답 문의", 2, "/admin/inquiries"],
      ["계약 확인 대기", 1, "/admin/inquiries"],
      ["광고료 미수", 4, "/admin/settlement"],
      ["여행사 수수료 미납", 2, "/admin/travel-bookings"],
      ["지급할 부동산 정산", 5, "/admin/settlement"],
      ["지급할 쇼핑·여행 정산", 6, "/admin/commerce"],
      ["거래처 변경 요청", 2, "/admin/partner-changes"],
    ]);
    expect(rows.find((r) => r.key === "adfee")?.amount).toBe(308_000);
    expect(rows.find((r) => r.key === "travel")?.note).toBe("기한 지남 1건");
    const adminHrefs = new Set(navItemsFor(me("ADMIN")).map((i) => i.href));
    for (const r of rows) expect(adminHrefs.has(r.href), r.href).toBe(true);
    expect(navBadges(t)).toEqual({ "/admin/approvals": 3, "/admin/inquiries": 3, "/admin/settlement": 9, "/admin/travel-bookings": 2, "/admin/commerce": 6, "/admin/partner-changes": 2 });
    const m = navModel(me("ADMIN"), "listings", t);
    if (m.mode !== "grouped") throw new Error("grouped expected");
    expect(Object.fromEntries(m.groups.map((g) => [g.label, g.badge]))).toEqual({ 부동산: 9, 상담: 3, "상품·콘텐츠": 3, 거래처: 2, "주문·정산": 8, 운영: 0 });
    expect(navBadges(null)).toEqual({});
    const m0 = navModel(me("ADMIN"), "listings", TODO0);
    if (m0.mode !== "grouped") throw new Error("grouped expected");
    expect(m0.groups.every((g) => g.badge === 0)).toBe(true);
    expect(todoItems(TODO0).every((r) => r.count === 0)).toBe(true);
  });

  it("every menu link is an existing admin page (routes unchanged)", () => {
    const hrefs = new Set((Object.keys(BEFORE) as Role[]).flatMap((r) => navItemsFor(me(r)).map((i) => i.href)));
    for (const h of hrefs) {
      const file = path.resolve(import.meta.dirname, "../../src/app", `.${h}`, "page.tsx");
      const dyn = path.resolve(import.meta.dirname, "../../src/app", `.${h.replace(/\/[^/]+$/, "/[type]")}`, "page.tsx");
      expect(existsSync(file) || existsSync(dyn), h).toBe(true);
    }
  });
});
