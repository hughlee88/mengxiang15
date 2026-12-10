import { describe, expect, it } from "vitest";
import { ACTIONS, can, ROLE_PERMISSIONS, type Role } from "@/server/rbac/permissions";
import { assertListingAccess, canAccessInquiry, canReadProductFeeSplit, canAccessListing, canAccessOffice, canAccessStore, inquiryScope, listingScope } from "@/server/rbac/ownership";
import { serializeStoreStats, serializeStoreProfile, type StoreStatsFull } from "@/server/rbac/serializers";
import { ApiError } from "@/server/errors";

const admin = { id: "a", role: "ADMIN" as Role };
const broker = { id: "b", role: "BROKER" as Role, officeId: "o1" };
const brokerNoOffice = { id: "b2", role: "BROKER" as Role, officeId: null };
const interp = { id: "i", role: "INTERPRETER" as Role };
const store = { id: "s", role: "STORE" as Role, storeId: "st1" };
const customer = { id: "c", role: "CUSTOMER" as Role };

describe("permission table", () => {
  it("every role maps only to known actions", () => {
    for (const acts of Object.values(ROLE_PERMISSIONS)) for (const a of acts) expect(ACTIONS).toContain(a);
  });
  it("approval is ADMIN-only", () => {
    for (const r of Object.keys(ROLE_PERMISSIONS) as Role[]) {
      expect(can(r, "listing:approve")).toBe(r === "ADMIN");
      expect(can(r, "settings:write")).toBe(r === "ADMIN");
      expect(can(r, "stats:commerce")).toBe(r === "ADMIN");
    }
  });
  it("only BROKER creates listings; INTERPRETER cannot update listings", () => {
    expect(can("BROKER", "listing:create")).toBe(true);
    expect(can("ADMIN", "listing:create")).toBe(false);
    expect(can("INTERPRETER", "listing:update")).toBe(false);
    expect(can("INTERPRETER", "listing:i18n:translate")).toBe(true);
    expect(can("BROKER", "listing:i18n:translate")).toBe(false);
  });
  it("STORE / CUSTOMER have no staff listing access", () => {
    expect(can("STORE", "listing:read")).toBe(false);
    expect(can("CUSTOMER", "listing:read")).toBe(false);
    expect(can("STORE", "stats:commerce")).toBe(false);
  });
});

describe("ownership", () => {
  const own = { officeId: "o1", status: "draft" };
  const other = { officeId: "o2", status: "approved" };
  it("broker: own office only", () => {
    expect(canAccessListing(broker, own, "write")).toBe(true);
    expect(canAccessListing(broker, other, "read")).toBe(false);
    expect(canAccessListing(brokerNoOffice, { officeId: "", status: "draft" }, "read")).toBe(false);
    expect(() => assertListingAccess(broker, other, "read")).toThrowError(ApiError);
    try {
      assertListingAccess(broker, other, "read");
    } catch (e) {
      expect((e as ApiError).status).toBe(404); // do not confirm foreign ids
    }
  });
  it("interpreter: read non-draft only, never write", () => {
    expect(canAccessListing(interp, other, "read")).toBe(true);
    expect(canAccessListing(interp, own, "read")).toBe(false);
    expect(canAccessListing(interp, other, "write")).toBe(false);
    expect(() => assertListingAccess(interp, other, "write")).toThrowError(/권한/);
  });
  it("admin: everything; store/customer: no listings", () => {
    expect(canAccessListing(admin, other, "write")).toBe(true);
    expect(canAccessListing(store, other, "read")).toBe(false);
    expect(canAccessListing(customer, other, "read")).toBe(false);
    expect(() => assertListingAccess(admin, null, "read")).toThrowError(ApiError);
  });
  it("listing scope filters", () => {
    expect(listingScope(admin)).toEqual({});
    expect(listingScope(broker)).toEqual({ officeId: "o1" });
    expect(listingScope(brokerNoOffice)).toEqual({ officeId: "__none__" });
    expect(listingScope(interp)).toEqual({ status: { not: "draft" } });
    expect(listingScope(store)).toEqual({ id: "__none__" });
  });
  it("inquiries: interpreter assigned only, store own only, customer own only", () => {
    const inq = { officeId: "o1", interpreterId: "i", storeId: "st1", userId: "c" };
    expect(canAccessInquiry(interp, inq)).toBe(true);
    expect(canAccessInquiry(interp, { ...inq, interpreterId: "other" })).toBe(false);
    expect(canAccessInquiry(interp, { ...inq, interpreterId: null })).toBe(false);
    expect(canAccessInquiry(store, inq)).toBe(true);
    expect(canAccessInquiry(store, { ...inq, storeId: "st2" })).toBe(false);
    expect(canAccessInquiry(broker, { ...inq, officeId: "o2" })).toBe(false);
    expect(canAccessInquiry(customer, { ...inq, userId: null })).toBe(false);
    expect(inquiryScope(interp)).toEqual({ interpreterId: "i", kind: { notIn: ["FIND_REQUEST", "PARTNERSHIP"] }, agencyId: null });
    // ADMIN-only kinds stay hidden even if one was (wrongly) assigned
    expect(canAccessInquiry(interp, { ...inq, kind: "FIND_REQUEST" })).toBe(false);
    expect(canAccessInquiry(interp, { ...inq, kind: "PARTNERSHIP" })).toBe(false);
    expect(canAccessInquiry(interp, { ...inq, kind: "RENT" })).toBe(true);
    expect(inquiryScope(store)).toEqual({ storeId: "st1" });
  });
  it("stores and offices", () => {
    expect(canAccessStore(store, "st1")).toBe(true);
    expect(canAccessStore(store, "st2")).toBe(false);
    expect(canAccessStore(broker, "st1")).toBe(false);
    expect(canAccessOffice(broker, "o1", "write")).toBe(true);
    expect(canAccessOffice(broker, "o2", "read")).toBe(false);
    expect(canAccessOffice(interp, "o1", "write")).toBe(false);
  });
});

describe("store serializer never leaks commerce figures", () => {
  const stats: StoreStatsFull = {
    storeId: "st1", storeCode: "S0001", storeName: "n", period: { from: "2026-12-01", to: "2026-12-31" }, scans: 12, visitors: 10, inquiries: 3, consulted: 2, contracts: 1,
    shares: null, sharesNote: "W4",
    commerce: { luxury: { count: 1, amount: 1800000 }, living: { count: 0, amount: 0 }, beauty: { count: 0, amount: 0 }, special: { count: 0, amount: 0 }, travel: { count: 2, amount: 300000 } },
    shopSalesTotal: 1800000, // a future field must not leak either
  };
  it("STORE gets allow-listed keys only", () => {
    const out = serializeStoreStats("STORE", stats) as Record<string, unknown>;
    expect(out).not.toHaveProperty("commerce");
    expect(out).not.toHaveProperty("shopSalesTotal");
    expect(JSON.stringify(out)).not.toMatch(/luxury|travel|1800000/);
    expect(out.visitors).toBe(10);
    expect(Object.keys(out).sort()).toEqual(["consulted", "contracts", "inquiries", "period", "scans", "shares", "sharesNote", "storeCode", "storeId", "storeName", "visitors"]);
  });
  it("ADMIN gets everything; other roles throw", () => {
    expect(serializeStoreStats("ADMIN", stats)).toHaveProperty("commerce");
    expect(() => serializeStoreStats("BROKER", stats)).toThrow();
  });
  it("store profile masks bank account for the store owner", () => {
    const s = { id: "st1", code: "S1", name: "n", addr: "", ownerName: "", phone: "", bankName: "b", bankAccount: "123-456-7890", accountHolder: "h", bizRegNo: "x", industry: "", memo: "secret", status: "ACTIVE" };
    const v = serializeStoreProfile("STORE", s) as Record<string, unknown>;
    expect(v.bankAccountMasked).toBe("****7890");
    expect(v).not.toHaveProperty("bankAccount");
    expect(v).not.toHaveProperty("memo");
  });
});

describe("revenue split permissions (HANDOFF 3.6 B-4/B-5)", () => {
  it("fee rules / templates / product splits are written by ADMIN only", () => {
    for (const r of Object.keys(ROLE_PERMISSIONS) as Role[]) {
      expect(can(r, "feerules:write")).toBe(r === "ADMIN");
      expect(can(r, "feerules:read")).toBe(r === "ADMIN");
      expect(can(r, "feesplit:write")).toBe(r === "ADMIN");
      expect(can(r, "feesplit:read")).toBe(r === "ADMIN");
      expect(can(r, "feesplit:read_own")).toBe(r === "SELLER" || r === "AGENCY" || r === "ADVERTISER");
    }
  });
  it("STORE never sees commerce split data", () => {
    expect(can("STORE", "feesplit:read")).toBe(false);
    expect(can("STORE", "feesplit:read_own")).toBe(false);
    const own = { ownerType: "SHOP_ITEM" as const, ownerId: "i1", sellerType: "SELLER", sellerId: "s" };
    expect(canReadProductFeeSplit(store, own)).toBe(false);
  });
  it("suppliers read only their own products", () => {
    const seller = { id: "u1", role: "SELLER" as Role };
    const agency = { id: "u2", role: "AGENCY" as Role, agencyId: "ag1" };
    const adv = { id: "u3", role: "ADVERTISER" as Role, partnerId: "p1" };
    const item = { ownerType: "SHOP_ITEM" as const, ownerId: "i1", sellerType: "SELLER", sellerId: "u1" };
    expect(canReadProductFeeSplit(seller, item)).toBe(true);
    expect(canReadProductFeeSplit(seller, { ...item, sellerId: "u9" })).toBe(false);
    expect(canReadProductFeeSplit(seller, { ...item, sellerType: "AGENCY" })).toBe(false);
    expect(canReadProductFeeSplit(agency, { ownerType: "TRAVEL_PRODUCT", ownerId: "t1", agencyId: "ag1" })).toBe(true);
    expect(canReadProductFeeSplit(agency, { ownerType: "TRAVEL_PRODUCT", ownerId: "t1", agencyId: "ag2" })).toBe(false);
    expect(canReadProductFeeSplit({ ...agency, agencyId: null }, { ownerType: "TRAVEL_PRODUCT", ownerId: "t1", agencyId: null })).toBe(false);
    expect(canReadProductFeeSplit(agency, { ownerType: "SHOP_ITEM", ownerId: "i2", sellerType: "AGENCY", sellerId: "ag1" })).toBe(true);
    expect(canReadProductFeeSplit(adv, { ownerType: "PARTNER", ownerId: "p1" })).toBe(true);
    expect(canReadProductFeeSplit(adv, { ownerType: "PARTNER", ownerId: "p2" })).toBe(false);
    expect(canReadProductFeeSplit(adv, item)).toBe(false);
    expect(canReadProductFeeSplit(broker, item)).toBe(false);
    expect(canReadProductFeeSplit(interp, item)).toBe(false);
    expect(canReadProductFeeSplit(customer, item)).toBe(false);
    expect(canReadProductFeeSplit(admin, item)).toBe(true);
  });
});

describe("raw material & contract permissions (2026-12-01)", () => {
  it("자료 올리기: ADMIN + BROKER only (never INTERPRETER / STORE / CUSTOMER); promote is ADMIN only", () => {
    for (const r of Object.keys(ROLE_PERMISSIONS) as Role[]) {
      expect(can(r, "listing:raw")).toBe(r === "ADMIN" || r === "BROKER");
      expect(can(r, "listing:raw:promote")).toBe(r === "ADMIN");
    }
  });
  it("contracts: BROKER submits, ADMIN reviews, both read; nobody else", () => {
    for (const r of Object.keys(ROLE_PERMISSIONS) as Role[]) {
      expect(can(r, "contract:submit")).toBe(r === "BROKER");
      expect(can(r, "contract:review")).toBe(r === "ADMIN");
      expect(can(r, "contract:read")).toBe(r === "ADMIN" || r === "BROKER");
    }
  });
});
