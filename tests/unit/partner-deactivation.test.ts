/**
 * 거래 중단 (owner decision 2026-12-10) + agency travel inquiries never go to interpreters — pure rules.
 * DB flow: partner-deactivation-db.test.ts.
 */
import { describe, expect, it } from "vitest";
import {
  bookingScope, canAccessInquiry, canAccessListing, canAccessOffice, canReadProductFeeSplit, inquiryScope, listingScope, ownPayeeAccount, partnerBlocked,
  type Actor,
} from "@/server/rbac/ownership";
import { canAccessContent, canCreateContent, contentScope } from "@/server/content/access";
import { LISTING_PARTNER_ACTIVE, contentPartnerActiveWhere, partnerChangeSummary, publicContentWhere } from "@/server/partner-status";
import { partnerActiveOf } from "@/server/auth/session";
import { deactivationMessage } from "@/components/admin/partner-confirm";

const interp: Actor = { id: "i1", role: "INTERPRETER" };
const broker: Actor = { id: "b1", role: "BROKER", officeId: "o1" };
const agency: Actor = { id: "a1", role: "AGENCY", agencyId: "ag1" };
const inq = (x: Partial<Parameters<typeof canAccessInquiry>[1]>) => ({ officeId: null, agencyId: null, kind: "RENT", interpreterId: "i1", storeId: null, userId: null, ...x });

describe("interpreters never see agency travel inquiries", () => {
  it("scope excludes ADMIN-only kinds and every inquiry routed to an agency", () => {
    expect(inquiryScope(interp)).toEqual({ interpreterId: "i1", kind: { notIn: ["FIND_REQUEST", "PARTNERSHIP"] }, agencyId: null });
  });
  it("row check: assigned RENT ok; agency TOUR, FIND_REQUEST, PARTNERSHIP denied even when assigned", () => {
    expect(canAccessInquiry(interp, inq({}))).toBe(true);
    expect(canAccessInquiry(interp, inq({ kind: "TOUR", agencyId: null }))).toBe(true); // legacy platform-handled travel inquiry
    expect(canAccessInquiry(interp, inq({ kind: "TOUR", agencyId: "ag1" }))).toBe(false);
    expect(canAccessInquiry(interp, inq({ kind: "FIND_REQUEST" }))).toBe(false);
    expect(canAccessInquiry(interp, inq({ kind: "PARTNERSHIP" }))).toBe(false);
    expect(canAccessInquiry(interp, inq({ interpreterId: "other" }))).toBe(false);
  });
});

describe("defence in depth: BROKER / AGENCY actors of an inactive partner", () => {
  const b0 = { ...broker, partnerActive: false };
  const a0 = { ...agency, partnerActive: false };
  it("partnerBlocked only for BROKER / AGENCY with partnerActive === false", () => {
    expect(partnerBlocked(b0)).toBe(true);
    expect(partnerBlocked(a0)).toBe(true);
    expect(partnerBlocked(broker)).toBe(false);
    expect(partnerBlocked({ ...broker, partnerActive: true })).toBe(false);
    expect(partnerBlocked({ ...interp, partnerActive: false })).toBe(false);
  });
  it("every scope / row check denies", () => {
    expect(listingScope(b0)).toEqual({ id: "__none__" });
    expect(inquiryScope(b0)).toEqual({ id: "__none__" });
    expect(inquiryScope(a0)).toEqual({ id: "__none__" });
    expect(bookingScope(a0)).toEqual({ id: "__none__" });
    expect(canAccessListing(b0, { officeId: "o1", status: "approved" }, "read")).toBe(false);
    expect(canAccessOffice(b0, "o1", "read")).toBe(false);
    expect(canAccessInquiry(b0, inq({ officeId: "o1", interpreterId: null }))).toBe(false);
    expect(canAccessInquiry(a0, inq({ agencyId: "ag1", kind: "TOUR", interpreterId: null }))).toBe(false);
    expect(ownPayeeAccount(b0)).toBeNull();
    expect(canReadProductFeeSplit(a0, { ownerType: "TRAVEL_PRODUCT", ownerId: "t", agencyId: "ag1" })).toBe(false);
    expect(contentScope(a0, "TOUR")).toEqual({ id: "__none__" });
    expect(canCreateContent(a0, "TRAVEL_PRODUCT")).toBe(false);
    expect(canAccessContent(a0, { type: "TOUR", id: "t", status: "approved", agencyId: "ag1" } as never, "read")).toBe(false);
    // the same actors with an active partner keep their access
    expect(canAccessListing(broker, { officeId: "o1", status: "approved" }, "read")).toBe(true);
    expect(inquiryScope(agency)).toMatchObject({ agencyId: "ag1", kind: "TOUR" });
  });
  it("session: BROKER / AGENCY of an inactive office / agency rejected; other roles unaffected", () => {
    expect(partnerActiveOf({ role: "BROKER", office: { active: false } })).toBe(false);
    expect(partnerActiveOf({ role: "AGENCY", agency: { active: false } })).toBe(false);
    expect(partnerActiveOf({ role: "BROKER", office: { active: true } })).toBe(true);
    expect(partnerActiveOf({ role: "AGENCY", agency: null })).toBe(true);
    expect(partnerActiveOf({ role: "ADMIN", office: { active: false } })).toBe(true);
  });
});

describe("public visibility fragments (query-time, no data change)", () => {
  it("listing → office active; shop item → no supplier or active supplier; tour / travel → no agency or active agency", () => {
    expect(LISTING_PARTNER_ACTIVE).toEqual({ office: { active: true } });
    expect(contentPartnerActiveWhere("SHOP_ITEM")).toEqual({ OR: [{ shopSupplierId: null }, { shopSupplier: { active: true } }] });
    expect(contentPartnerActiveWhere("TOUR")).toEqual({ OR: [{ agencyId: null }, { agency: { active: true } }] });
    expect(contentPartnerActiveWhere("TRAVEL_PRODUCT")).toEqual({ OR: [{ agencyId: null }, { agency: { active: true } }] });
    expect(contentPartnerActiveWhere("PARTNER")).toEqual({});
  });
  it("publicContentWhere AND-s approved + partner + extra (filters can never widen it)", () => {
    expect(publicContentWhere("TRAVEL_PRODUCT", { tourId: "t1" })).toEqual({
      AND: [{ status: "approved" }, { OR: [{ agencyId: null }, { agency: { active: true } }] }, { tourId: "t1" }],
    });
  });
  it("summary counts", () => {
    expect(partnerChangeSummary({ suspended: ["a", "b"], restored: [], notRestored: [] })).toEqual({ suspended: 2, restored: 0, notRestored: 0 });
  });
});

describe("admin confirmation text (Korean)", () => {
  it("agency: accounts suspended + products hidden, with counts", () => {
    const m = deactivationMessage("agency", "시험 여행사", { kind: "agency", active: true, accounts: 2, items: { tours: 1, travelProducts: 3 } });
    expect(m).toContain("'시험 여행사' 여행사를 '거래 중지'");
    expect(m).toContain("여행사 로그인 계정 2개가 바로 사용 중지");
    expect(m).toContain("관광지 1개, 여행 상품 3개");
    expect(m).toContain("고객 화면에서 숨겨집니다");
    expect(m).toContain("따로 사용 중지한 계정은 그대로");
  });
  it("office without counts (impact request failed) and supplier (no accounts)", () => {
    const o = deactivationMessage("office", "시험 사무소", null);
    expect(o).toContain("중개사 로그인 계정이 바로 사용 중지");
    expect(o).toContain("매물이 고객 화면에서 숨겨집니다");
    const s = deactivationMessage("supplier", "시험 공급자", { kind: "supplier", active: true, accounts: 0, items: { shopItems: 4 } });
    expect(s).not.toContain("계정");
    expect(s).toContain("공개 중인 상품 4개");
  });
});
