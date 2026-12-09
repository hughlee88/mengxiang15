/**
 * Staff navigation config (src/components/admin/nav.ts) — 2026-12-09 owner request: the ADMIN menu is grouped.
 * Every role sees exactly the same items (labels, links, order) as the former flat row; ADMIN additionally sees the new
 * 상품공급자·판매자. Roles with ≤ 5 items keep one flat row; empty groups are hidden; every link is an existing page.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FLAT_MAX, NAV_GROUPS, navItemsFor, navModel } from "@/components/admin/nav";
import { ROLE_PERMISSIONS, type Role } from "@/server/rbac/permissions";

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
  it.each(Object.keys(BEFORE) as (keyof typeof BEFORE)[])("%s: same items as before (ADMIN + 상품공급자·판매자)", (role) => {
    const expected = role === "ADMIN" ? [...BEFORE.ADMIN.slice(0, 7), "상품공급자·판매자 /admin/suppliers", ...BEFORE.ADMIN.slice(7)] : BEFORE[role];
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
      ["상품·콘텐츠", ["콘텐츠", "승인 대기"]],
      ["거래처", ["QR 매장", "여행사", "상품공급자·판매자", "사무소·직원 계정"]],
      ["주문·정산", ["주문", "쇼핑·여행 정산", "여행사 실적·수수료", "광고비"]],
      ["운영", ["설정", "통계", "원본 보관"]],
    ]);
    expect(m.groups.flatMap((g) => g.items).length).toBe(navItemsFor(me("ADMIN")).length);
    expect(m.groups.every((g) => g.items.length > 0)).toBe(true);
    expect(NAV_GROUPS.map((g) => g.key)).toContain("mine"); // defined, hidden for ADMIN (no own items)
  });

  it("the current page's group is open and marked; unknown / editor pages fall back to the first group", () => {
    const cases: [Parameters<typeof navModel>[1], string][] = [
      ["suppliers", "거래처"], ["properties", "부동산"], ["contract", "상담"], ["approvals", "상품·콘텐츠"], ["travelbookings", "주문·정산"], ["archive", "운영"], ["editor", "부동산"],
    ];
    for (const [page, group] of cases) {
      const m = navModel(me("ADMIN"), page);
      if (m.mode !== "grouped") throw new Error("grouped expected");
      expect(m.groups.find((g) => g.key === m.openKey)?.label).toBe(group);
      expect(m.groups.filter((g) => g.current).map((g) => g.label)).toEqual(page === "editor" ? [] : [group]);
    }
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
