/**
 * W3 content — pure rules: ownership per role, status machine + approval requirements, i18n publish gating and
 * customer text picking, media slots, store display names, map URL rule, permissions table.
 */
import { describe, expect, it } from "vitest";
import { ApiError } from "@/server/errors";
import { assertContentAccess, canAccessContent, canCreateContent, contentScope, isOwner } from "@/server/content/access";
import { contentStatusAfterEdit, missingForApproval, planContentTransition, supplierMissing } from "@/server/content/status";
import { cleanExtra, contentTranslationMissing, pickPublicContentText } from "@/server/content/i18n";
import { checkContentMediaSlot } from "@/server/content/media";
import { zMapUrl } from "@/server/content/schemas";
import { storeDisplayName } from "@/server/tracking/scan";
import { can } from "@/server/rbac/permissions";
import type { Actor } from "@/server/rbac/ownership";

const admin: Actor = { id: "a", role: "ADMIN" };
const seller: Actor = { id: "s1", role: "SELLER" };
const seller2: Actor = { id: "s2", role: "SELLER" };
const agency: Actor = { id: "ag-user", role: "AGENCY", agencyId: "ag1" };
const agencyNoLink: Actor = { id: "ag-user2", role: "AGENCY", agencyId: null };
const adv: Actor = { id: "adv", role: "ADVERTISER", partnerId: "p1" };
const interp: Actor = { id: "i", role: "INTERPRETER" };
const store: Actor = { id: "st", role: "STORE", storeId: "st1" };
const broker: Actor = { id: "b", role: "BROKER", officeId: "o1" };

const shop = (o: Partial<{ status: string; sellerType: string; sellerId: string | null }> = {}) => ({ type: "SHOP_ITEM" as const, id: "x", status: "draft", sellerType: "SELLER", sellerId: "s1", ...o });
const tp = { type: "TRAVEL_PRODUCT" as const, id: "t", status: "pending", agencyId: "ag1" };
const partner = (id: string) => ({ type: "PARTNER" as const, id, status: "approved" });

function err(f: () => unknown): ApiError {
  try {
    f();
  } catch (e) {
    if (e instanceof ApiError) return e;
    throw e;
  }
  throw new Error("expected ApiError");
}

describe("content ownership", () => {
  it("SELLER: own shop items only; never other types", () => {
    expect(canAccessContent(seller, shop(), "write")).toBe(true);
    expect(canAccessContent(seller2, shop(), "read")).toBe(false);
    expect(canAccessContent(seller, shop({ sellerType: "PLATFORM", sellerId: null }), "read")).toBe(false);
    expect(canAccessContent(seller, tp, "read")).toBe(false);
    expect(err(() => assertContentAccess(seller2, shop(), "read")).status).toBe(404);
  });
  it("AGENCY: own tours / travel products; agency id required", () => {
    expect(canAccessContent(agency, tp, "write")).toBe(true);
    expect(canAccessContent(agency, { ...tp, agencyId: "ag2" }, "read")).toBe(false);
    expect(canAccessContent(agencyNoLink, { ...tp, agencyId: null }, "read")).toBe(false);
    expect(canAccessContent(agency, shop({ sellerType: "AGENCY", sellerId: "ag1" }), "read")).toBe(false);
  });
  it("ADVERTISER: own partner page only", () => {
    expect(canAccessContent(adv, partner("p1"), "write")).toBe(true);
    expect(canAccessContent(adv, partner("p2"), "read")).toBe(false);
    expect(isOwner(adv, shop())).toBe(false);
  });
  it("INTERPRETER reads submitted content only, never writes; STORE / BROKER nothing", () => {
    expect(canAccessContent(interp, shop({ status: "pending" }), "read")).toBe(true);
    expect(canAccessContent(interp, shop({ status: "draft" }), "read")).toBe(false);
    expect(canAccessContent(interp, shop({ status: "pending" }), "write")).toBe(false);
    expect(err(() => assertContentAccess(interp, shop({ status: "pending" }), "write")).status).toBe(403);
    for (const a of [store, broker]) {
      expect(canAccessContent(a, shop({ status: "approved" }), "read")).toBe(false);
      expect(contentScope(a, "SHOP_ITEM")).toEqual({ id: "__none__" });
    }
  });
  it("list scopes", () => {
    expect(contentScope(admin, "PARTNER")).toEqual({});
    expect(contentScope(seller, "SHOP_ITEM")).toEqual({ sellerType: "SELLER", sellerId: "s1" });
    expect(contentScope(seller, "TOUR")).toEqual({ id: "__none__" });
    expect(contentScope(agency, "TOUR")).toEqual({ agencyId: "ag1" });
    expect(contentScope(agencyNoLink, "TRAVEL_PRODUCT")).toEqual({ agencyId: "__none__" });
    expect(contentScope(adv, "PARTNER")).toEqual({ id: "p1" });
    expect(contentScope(interp, "TOUR")).toEqual({ status: { not: "draft" } });
  });
  it("who may create what", () => {
    expect(canCreateContent(admin, "PARTNER")).toBe(true);
    expect(canCreateContent(seller, "SHOP_ITEM")).toBe(true);
    expect(canCreateContent(seller, "TOUR")).toBe(false);
    expect(canCreateContent(agency, "TRAVEL_PRODUCT")).toBe(true);
    expect(canCreateContent(agencyNoLink, "TOUR")).toBe(false);
    expect(canCreateContent(adv, "PARTNER")).toBe(false); // ADMIN creates partner pages, advertisers edit their own
    expect(canCreateContent(store, "SHOP_ITEM")).toBe(false);
    expect(canCreateContent(interp, "SHOP_ITEM")).toBe(false);
  });
  it("permissions table: suppliers read content + own fee split, never approve; STORE nothing", () => {
    for (const r of ["SELLER", "AGENCY", "ADVERTISER"] as const) {
      expect(can(r, "content:read")).toBe(true);
      expect(can(r, "feesplit:read_own")).toBe(true);
      expect(can(r, "content:approve")).toBe(false);
      expect(can(r, "content:manage")).toBe(false);
      expect(can(r, "feesplit:write")).toBe(false);
    }
    expect(can("STORE", "content:read")).toBe(false);
    expect(can("INTERPRETER", "content:i18n:translate")).toBe(true);
    expect(can("ADMIN", "content:approve")).toBe(true);
    expect(can("ADMIN", "agency:manage")).toBe(true);
  });
});

describe("content status machine", () => {
  const none = { missing: [] };
  it("suppliers submit / withdraw; only ADMIN approves, rejects, hides", () => {
    expect(planContentTransition("SELLER", "submit", "draft", none)).toBe("pending");
    expect(planContentTransition("SELLER", "withdraw", "approved", none)).toBe("draft");
    for (const a of ["approve", "reject", "hide", "unhide"] as const) expect(err(() => planContentTransition("SELLER", a, "pending", { missing: [], reason: "x" })).status).toBe(403);
    expect(err(() => planContentTransition("AGENCY", "approve", "pending", none)).status).toBe(403);
    expect(err(() => planContentTransition("ADVERTISER", "approve", "pending", none)).status).toBe(403);
  });
  it("승인 요청 needs the supplier's requirements; operator-only ones (명품 정품 감정 확인) do not block it", () => {
    const photo = { key: "media.photo", label: "상품 사진" };
    const auth = { key: "authCertified", label: "명품 정품 감정 확인", operatorOnly: true };
    const e = err(() => planContentTransition("SELLER", "submit", "draft", { missing: [photo, auth] }));
    expect(e.code).toBe("SUBMIT_INCOMPLETE");
    expect((e.details as { missing: unknown[] }).missing).toEqual([photo]);
    expect(planContentTransition("SELLER", "submit", "draft", { missing: [auth] })).toBe("pending");
    expect(err(() => planContentTransition("ADMIN", "approve", "pending", { missing: [auth] })).code).toBe("CONTENT_INCOMPLETE");
    expect(supplierMissing([photo, auth])).toEqual([photo]);
    const lux = missingForApproval({ type: "SHOP_ITEM", ko: { title: "가방", extra: {} }, photoCount: 1, mediaCount: 1, price: BigInt(1000), cat: "luxury", cond: "NEW", authCertified: false });
    expect(lux).toEqual([auth]);
  });
  it("ADMIN publishes directly from draft; requirements block; reject needs a reason; wrong state 409", () => {
    expect(planContentTransition("ADMIN", "approve", "draft", none)).toBe("approved");
    expect(err(() => planContentTransition("ADMIN", "approve", "pending", { missing: [{ key: "price", label: "가격" }] })).code).toBe("CONTENT_INCOMPLETE");
    expect(err(() => planContentTransition("ADMIN", "reject", "pending", { missing: [], reason: " " })).code).toBe("REASON_REQUIRED");
    expect(err(() => planContentTransition("ADMIN", "hide", "draft", none)).code).toBe("INVALID_TRANSITION");
    expect(planContentTransition("ADMIN", "unhide", "hidden", none)).toBe("approved");
  });
  it("supplier edits of published / hidden content need re-approval; ADMIN edits keep the status", () => {
    expect(contentStatusAfterEdit("SELLER", "approved")).toBe("pending");
    expect(contentStatusAfterEdit("ADVERTISER", "hidden")).toBe("pending");
    expect(contentStatusAfterEdit("AGENCY", "draft")).toBe("draft");
    expect(contentStatusAfterEdit("ADMIN", "approved")).toBe("approved");
  });
  it("approval requirements per type (used → defect; luxury → authenticity; price; photo; partner benefit)", () => {
    const ok = { title: "가방", extra: {} as Record<string, string> };
    const keys = (x: Parameters<typeof missingForApproval>[0]) => missingForApproval(x).map((m) => m.key);
    expect(keys({ type: "SHOP_ITEM", ko: ok, photoCount: 1, mediaCount: 1, price: BigInt(1000), cat: "living", cond: "NEW" })).toEqual([]);
    expect(keys({ type: "SHOP_ITEM", ko: ok, photoCount: 1, mediaCount: 1, price: BigInt(1000), cat: "living", cond: "USED" })).toEqual(["ko.extra.defect"]);
    expect(keys({ type: "SHOP_ITEM", ko: ok, photoCount: 0, mediaCount: 0, price: BigInt(0), cat: "luxury", cond: "NEW", authCertified: false })).toEqual(["price", "media.photo", "authCertified"]);
    expect(keys({ type: "SHOP_ITEM", ko: null, photoCount: 1, mediaCount: 1, price: BigInt(1), cat: "luxury", cond: "NEW", authCertified: true })).toEqual(["ko.title"]);
    expect(keys({ type: "TRAVEL_PRODUCT", ko: ok, photoCount: 0, mediaCount: 0, price: BigInt(5), agencyId: null })).toEqual(["agencyId"]);
    expect(keys({ type: "TOUR", ko: ok, photoCount: 0, mediaCount: 0 })).toEqual(["media.photo"]);
    expect(keys({ type: "PARTNER", ko: { title: "식당", extra: { benefit: "음료 무료" } }, photoCount: 0, mediaCount: 1 })).toEqual([]);
    expect(keys({ type: "PARTNER", ko: ok, photoCount: 0, mediaCount: 0 })).toEqual(["media", "ko.extra.benefit"]);
  });
});

describe("content translations", () => {
  const ko = { lang: "ko" as const, title: "중고 의자", desc: "튼튼함", tags: [], extra: { defect: "다리 흠집" }, reviewStatus: "draft" };
  const zhDraft = { lang: "zh_CN" as const, title: "[机器翻译] 二手椅子", desc: "[机器翻译] 结实", tags: [], extra: { defect: "[机器翻译] 椅腿划痕" }, reviewStatus: "draft" };
  const zhPub = { ...zhDraft, title: "二手椅子", desc: "结实", extra: { defect: "椅腿划痕" }, reviewStatus: "published" };
  it("unreviewed machine text is never public; zh-CN needs published zh-CN; ko uses the original; legacy en rows are ignored", () => {
    expect(pickPublicContentText("SHOP_ITEM", [ko, zhDraft], "zh-CN")).toBeNull();
    expect(pickPublicContentText("SHOP_ITEM", [ko, zhDraft], "ko")).toMatchObject({ lang: "ko", title: "중고 의자", extra: { defect: "다리 흠집" } });
    expect(pickPublicContentText("SHOP_ITEM", [ko, zhPub], "zh-CN")).toMatchObject({ lang: "zh-CN", title: "二手椅子", extra: { defect: "椅腿划痕" }, untranslated: [] });
    const enPub = { ...zhPub, lang: "en" as const, title: "Used chair" };
    expect(pickPublicContentText("SHOP_ITEM", [ko, zhDraft, enPub], "zh-CN")).toBeNull();
    expect(pickPublicContentText("SHOP_ITEM", [{ ...ko, title: "" }, enPub, zhPub], "ko")).toMatchObject({ lang: "zh-CN" });
  });
  it("a Korean value added after publishing is null + untranslated (never Korean to zh-CN)", () => {
    const zhOld = { ...zhPub, extra: {} };
    const t = pickPublicContentText("SHOP_ITEM", [ko, zhOld], "zh-CN")!;
    expect(t.extra).toEqual({ defect: null });
    expect(t.untranslated).toEqual(["defect"]);
    expect(JSON.stringify(t)).not.toContain("흠집");
  });
  it("publishing needs title, desc and every Korean extra value translated", () => {
    expect(contentTranslationMissing("SHOP_ITEM", ko, { title: "二手椅子", desc: "结实", extra: {} }).map((m) => m.key)).toEqual(["extra.defect"]);
    expect(contentTranslationMissing("SHOP_ITEM", ko, { title: "", desc: "", extra: { defect: "x" } }).map((m) => m.key)).toEqual(["title", "desc"]);
    expect(contentTranslationMissing("SHOP_ITEM", ko, { title: "a", desc: "b", extra: { defect: "c" } })).toEqual([]);
  });
  it("extra keys are whitelisted per type", () => {
    expect(cleanExtra("SHOP_ITEM", { defect: " a ", benefit: "x", evil: "y" })).toEqual({ defect: "a" });
    expect(cleanExtra("PARTNER", { benefit: "b", defect: "x" })).toEqual({ benefit: "b" });
    expect(cleanExtra("TOUR", null)).toEqual({});
  });
});

describe("misc rules", () => {
  it("media slots per content type", () => {
    expect(() => checkContentMediaSlot("SHOP_ITEM", "photo", "photo", 9)).not.toThrow();
    expect(err(() => checkContentMediaSlot("SHOP_ITEM", "photo", "photo", 10)).code).toBe("CATEGORY_FULL");
    expect(err(() => checkContentMediaSlot("SHOP_ITEM", "video", "photo", 0)).code).toBe("WRONG_MEDIA_KIND");
    expect(err(() => checkContentMediaSlot("SHOP_ITEM", "room", "photo", 0)).code).toBe("CATEGORY_NOT_ALLOWED");
    expect(err(() => checkContentMediaSlot("PARTNER", "video", "video", 1)).code).toBe("CATEGORY_FULL");
    expect(() => checkContentMediaSlot("TOUR", "mapWide", "photo", 0)).not.toThrow();
    expect(err(() => checkContentMediaSlot("SHOP_ITEM", "mapWide", "photo", 0)).code).toBe("CATEGORY_NOT_ALLOWED");
  });
  it("store display names: zh → nameZh, fallback Korean name (legacy English names are never used)", () => {
    const s = { name: "노형 카페", nameZh: "老衡咖啡", nameEn: "Nohyeong Cafe" };
    expect(storeDisplayName(s, "zh-CN")).toBe("老衡咖啡");
    expect(storeDisplayName(s, "en")).toBe("老衡咖啡");
    expect(storeDisplayName(s, "ko")).toBe("노형 카페");
    expect(storeDisplayName({ name: "노형 카페", nameZh: " " }, "zh-CN")).toBe("노형 카페");
  });
  it("map links: https only, never Google", () => {
    expect(zMapUrl.safeParse("https://map.naver.com/p/x").success).toBe(true);
    expect(zMapUrl.safeParse("https://uri.amap.com/marker?position=1,2").success).toBe(true);
    expect(zMapUrl.safeParse("").success).toBe(true);
    expect(zMapUrl.safeParse("http://map.naver.com").success).toBe(false);
    expect(zMapUrl.safeParse("https://maps.google.com/?q=jeju").success).toBe(false);
    expect(zMapUrl.safeParse("https://goo.gl").success).toBe(false);
    expect(zMapUrl.safeParse("javascript:alert(1)").success).toBe(false);
  });
});
