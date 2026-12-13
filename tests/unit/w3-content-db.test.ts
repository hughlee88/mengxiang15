/**
 * W3 DB integration: content registration (shop / tours / travel products / partners) — RBAC ownership per role,
 * approval transitions, i18n publish gating (machine drafts never public), used-item defect rule, public serializers,
 * fee split init per template, approval queue, commerce / land-report / sell-request inquiries (attribution kept, store
 * dashboard without commerce, notifications), content media read rule, estate land rules, store Chinese names.
 * Runs against a THROWAWAY database after `prisma migrate deploy` + `prisma db seed`. Skipped unless M15_TEST_DATABASE_URL:
 *   M15_TEST_DATABASE_URL=postgresql://…/m15_test_xxx npx vitest run tests/unit/w3-content-db.test.ts
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiError } from "@/server/errors";
import type { Actor } from "@/server/rbac/ownership";

const URL = process.env.M15_TEST_DATABASE_URL;
const d = URL ? describe : describe.skip;
let storageDir = "";
if (URL) process.env.DATABASE_URL = URL;

async function code(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    if (e instanceof ApiError) return e.code;
    if (e instanceof Error) return e.constructor.name + ":" + e.message.slice(0, 200);
    throw e;
  }
}

let vseq = 0;
const vid = () => "v" + (Date.now().toString(16) + (++vseq).toString(16).padStart(6, "0")).padStart(32, "0");
const futureDay = (days: number) => new Date(Date.now() + 9 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);

d("W3 content — DB", () => {
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let admin: Actor, seller1: Actor, seller2: Actor, agency1: Actor, agency2: Actor, adv1: Actor, adv2: Actor, interp1: Actor, store1: Actor, broker1: Actor;
  let svc: {
    content: typeof import("@/server/content/service");
    pub: typeof import("@/server/content/public");
    media: typeof import("@/server/content/media");
    fees: typeof import("@/server/settlement/product-fee-splits");
    inq: typeof import("@/server/inquiries/service");
    scan: typeof import("@/server/tracking/scan");
    stores: typeof import("@/server/stores/service");
    stats: typeof import("@/server/stores/stats");
    jobs: typeof import("@/server/translate/jobs");
    tr: typeof import("@/server/translate");
    listings: typeof import("@/server/listings/service");
  };
  const addPhoto = (ownerType: string, ownerId: string, category = "photo") =>
    db.media.create({ data: { ownerType: ownerType as never, ownerId, category: category as never, kind: "photo", storageKey: `test/${ownerId}/${Date.now()}-${++vseq}.jpg`, mime: "image/jpeg", sizeBytes: 10, processStatus: "ready", uploadedBy: admin.id } });

  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(os.tmpdir(), "m15-w3-storage-"));
    process.env.STORAGE_DIR = storageDir;
    db = (await import("@/server/db")).getDb();
    svc = {
      content: await import("@/server/content/service"),
      pub: await import("@/server/content/public"),
      media: await import("@/server/content/media"),
      fees: await import("@/server/settlement/product-fee-splits"),
      inq: await import("@/server/inquiries/service"),
      scan: await import("@/server/tracking/scan"),
      stores: await import("@/server/stores/service"),
      stats: await import("@/server/stores/stats"),
      jobs: await import("@/server/translate/jobs"),
      tr: await import("@/server/translate"),
      listings: await import("@/server/listings/service"),
    };
    svc.jobs.setTranslationScheduler(() => {});
    const u = async (email: string) => {
      const x = await db.user.findUniqueOrThrow({ where: { email } });
      return { id: x.id, role: x.role, officeId: x.officeId, storeId: x.storeId, agencyId: x.agencyId, partnerId: x.partnerId } as Actor;
    };
    admin = await u("admin@m15.local");
    seller1 = await u("seller1@m15.local");
    agency1 = await u("agency1@m15.local");
    adv1 = await u("advertiser1@m15.local");
    adv2 = await u("advertiser2@m15.local");
    interp1 = await u("interp1@m15.local");
    store1 = await u("store1@m15.local");
    broker1 = await u("broker1@m15.local");
    const s2 = await db.user.create({ data: { email: `seller2_${Date.now()}@m15.local`, role: "SELLER", name: "seller2" } });
    seller2 = { id: s2.id, role: "SELLER" };
    const ag2 = await db.agency.create({ data: { name: "다른 여행사" } });
    const a2u = await db.user.create({ data: { email: `agency2_${Date.now()}@m15.local`, role: "AGENCY", agencyId: ag2.id, name: "agency2" } });
    agency2 = { id: a2u.id, role: "AGENCY", agencyId: ag2.id };
  });
  afterAll(async () => {
    svc?.tr.setTranslator(null);
    await db?.$disconnect();
    if (storageDir) await rm(storageDir, { recursive: true, force: true });
  });

  it("seller: own shop item, forced seller fields, ADMIN-only fields refused, used needs a defect, fee split v1 from SHOP template (read-only)", async () => {
    expect(await code(svc.content.createContent(seller1, "SHOP_ITEM", { cat: "living", cond: "USED", price: 30000, ko: { title: "의자" } }, "ip"))).toBe("DEFECT_REQUIRED");
    expect(await code(svc.content.createContent(seller1, "SHOP_ITEM", { cat: "living", cond: "NEW", price: 30000, official: true }, "ip"))).toBe("FORBIDDEN");
    expect(await code(svc.content.createContent(seller1, "TOUR", { ko: { title: "x" } }, "ip"))).toBe("FORBIDDEN");
    const r = await svc.content.createContent(seller1, "SHOP_ITEM", { cat: "living", cond: "USED", price: 30000, ko: { title: "의자", desc: "튼튼", extra: { defect: "다리 흠집" } } }, "ip");
    expect(r.item).toMatchObject({ status: "draft", sellerType: "SELLER", sellerId: seller1.id, official: false, authCertified: false, price: 30000 });
    expect(r.item.i18n.ko?.extra).toEqual({ defect: "다리 흠집" });
    const id = r.item.id;
    // template copy: SHOP v1 (platform 10% + QR store 0%)
    const split = await svc.fees.productSplitOverview(db, seller1, "SHOP_ITEM", id);
    expect(split.current?.rows.map((x) => [x.partyCode, x.valueBp])).toEqual([["PLATFORM", 1000], ["STORE", 0]]);
    expect(split.current?.rows[0]).not.toHaveProperty("accountId");
    expect(await code(svc.fees.putProductSplit(db, seller1, "SHOP_ITEM", id, { rows: [], reason: "x" }))).toBe("FORBIDDEN");
    expect(await code(svc.fees.productSplitOverview(db, seller2, "SHOP_ITEM", id))).toBe("NOT_FOUND");
    expect(await code(svc.fees.productSplitOverview(db, store1, "SHOP_ITEM", id))).toBe("FORBIDDEN");
    // other seller / store / broker cannot see or edit it
    expect(await code(svc.content.getContent(seller2, "SHOP_ITEM", id))).toBe("NOT_FOUND");
    expect(await code(svc.content.updateContent(seller2, "SHOP_ITEM", id, { price: 1 }, "ip"))).toBe("NOT_FOUND");
    expect(await code(svc.content.getContent(store1, "SHOP_ITEM", id))).toBe("FORBIDDEN");
    expect(await code(svc.content.getContent(broker1, "SHOP_ITEM", id))).toBe("FORBIDDEN");
    expect((await svc.content.listContent(seller2, "SHOP_ITEM", {})).items.some((x) => x.id === id)).toBe(false);
    expect((await svc.content.listContent(seller1, "SHOP_ITEM", {})).items.some((x) => x.id === id)).toBe(true);
    // clearing the defect of a used item is refused (patch and i18n PUT)
    expect(await code(svc.content.updateContent(seller1, "SHOP_ITEM", id, { ko: { extra: { defect: null } } }, "ip"))).toBe("DEFECT_REQUIRED");
    expect(await code(svc.content.putContentI18n(seller1, "SHOP_ITEM", id, "ko", { title: "의자", extra: {} }, "ip"))).toBe("DEFECT_REQUIRED");
  });

  it("approval: supplier submits, cannot approve; ADMIN approval needs requirements; i18n publish gating; supplier edit → re-approval", async () => {
    const { item } = await svc.content.createContent(seller1, "SHOP_ITEM", { cat: "living", cond: "USED", price: 50000, ko: { title: "책상", desc: "원목", extra: { defect: "없음" } } }, "ip");
    const id = item.id;
    // 승인 요청 is refused while the seller's own requirements are missing (no photo yet)
    expect(await code(svc.content.transitionContent(seller1, "SHOP_ITEM", id, "submit", undefined, "ip"))).toBe("SUBMIT_INCOMPLETE");
    expect(await code(svc.content.transitionContent(admin, "SHOP_ITEM", id, "approve", undefined, "ip"))).toBe("CONTENT_INCOMPLETE"); // no photo
    await addPhoto("SHOP_ITEM", id);
    expect((await svc.content.transitionContent(seller1, "SHOP_ITEM", id, "submit", undefined, "ip")).status).toBe("pending");
    expect(await code(svc.content.transitionContent(seller1, "SHOP_ITEM", id, "approve", undefined, "ip"))).toBe("FORBIDDEN");
    expect(await code(svc.content.transitionContent(admin, "SHOP_ITEM", id, "reject", "", "ip"))).toBe("REASON_REQUIRED");
    // pending items are in the approval queue (ADMIN only)
    const q = await svc.content.approvalQueue(admin);
    expect(q.items.some((x) => x.type === "SHOP_ITEM" && x.id === id && x.owner.kind === "SELLER")).toBe(true);
    expect(q.counts.SHOP_ITEM).toBeGreaterThanOrEqual(2); // + seed_shop_s2
    expect(await code(svc.content.approvalQueue(seller1))).toBe("FORBIDDEN");
    expect((await svc.content.transitionContent(admin, "SHOP_ITEM", id, "approve", undefined, "ip")).status).toBe("approved");

    // approved but no published zh-CN text → not public in zh-CN; public in ko (original)
    const ids = async (lang: string) => (await svc.pub.listPublicContent("SHOP_ITEM", new URLSearchParams({ lang, take: "50" }))).items.map((x) => x!.id);
    expect(await ids("zh-CN")).not.toContain(id);
    expect(await ids("ko")).toContain(id);
    // machine draft (auto translation) stays private
    await db.featureFlag.upsert({ where: { key: "autoTranslate" }, create: { key: "autoTranslate", enabled: true }, update: { enabled: true } });
    svc.tr.setTranslator(new svc.tr.DevTranslator());
    await svc.content.updateContent(seller1, "SHOP_ITEM", id, { ko: { desc: "원목 책상" } }, "ip"); // → pending again (re-approval)
    const r1 = await svc.jobs.runTranslationJobs({ targetType: "content", targetId: `SHOP_ITEM:${id}` });
    expect(r1.done).toBe(1); // zh-CN only (English is no longer machine-translated)
    expect(await db.contentI18n.count({ where: { ownerType: "SHOP_ITEM", ownerId: id, lang: "en" } })).toBe(0);
    const zh = await db.contentI18n.findUniqueOrThrow({ where: { ownerType_ownerId_lang: { ownerType: "SHOP_ITEM", ownerId: id, lang: "zh_CN" } } });
    expect(zh).toMatchObject({ source: "machine", reviewStatus: "draft" });
    expect(zh.title.startsWith("[机器翻译]")).toBe(true);
    expect(zh.extra).toEqual({ defect: "[机器翻译] 없음" });
    expect((await svc.content.getContent(seller1, "SHOP_ITEM", id)).status).toBe("pending");
    expect(await ids("ko")).not.toContain(id); // pending is not public at all
    await svc.content.transitionContent(admin, "SHOP_ITEM", id, "approve", undefined, "ip");
    expect(await ids("zh-CN")).not.toContain(id);
    // interpreter publishes: every Korean value must be translated
    expect(await code(svc.content.putContentI18n(interp1, "SHOP_ITEM", id, "zh-CN", { title: "书桌", desc: "实木书桌", extra: {}, reviewStatus: "published" }, "ip"))).toBe("TRANSLATION_INCOMPLETE");
    expect(await code(svc.content.putContentI18n(seller1, "SHOP_ITEM", id, "zh-CN", { title: "书桌", reviewStatus: "published" }, "ip"))).toBe("FORBIDDEN");
    await svc.content.putContentI18n(interp1, "SHOP_ITEM", id, "zh-CN", { title: "书桌", desc: "实木书桌", extra: { defect: "无" }, reviewStatus: "published" }, "ip");
    expect(await ids("zh-CN")).toContain(id);
    expect(await ids("en")).toContain(id); // lang=en (removed) is served as the default zh-CN
    // public view: no seller identity / staff fields, no Korean
    const pub = await svc.pub.getPublicContent("SHOP_ITEM", id, "zh-CN");
    expect(pub).toMatchObject({ seller: "USER", cond: "USED", extra: { defect: "无" }, text: { lang: "zh-CN", title: "书桌" } });
    const s = JSON.stringify(pub);
    for (const leak of [seller1.id, "sellerId", "createdBy", "approvedBy", "rejectReason", "status", "책상", "[机器翻译]"]) expect(s).not.toContain(leak);
    // supplier edit of published content → pending (hidden from customers until re-approved)
    await svc.content.updateContent(seller1, "SHOP_ITEM", id, { price: 45000 }, "ip");
    expect((await svc.content.getContent(admin, "SHOP_ITEM", id)).status).toBe("pending");
    expect(await code(svc.pub.getPublicContent("SHOP_ITEM", id, "zh-CN"))).toBe("NOT_FOUND");
    // ADMIN edit keeps the status; ADMIN-created platform item is published directly from draft
    await svc.content.transitionContent(admin, "SHOP_ITEM", id, "approve", undefined, "ip");
    await svc.content.updateContent(admin, "SHOP_ITEM", id, { sort: 3 }, "ip");
    expect((await svc.content.getContent(admin, "SHOP_ITEM", id)).status).toBe("approved");
    // seller's luxury item: 명품 정품 감정 확인 is the operator's check → it does not block 승인 요청
    const sLux = await svc.content.createContent(seller1, "SHOP_ITEM", { cat: "luxury", cond: "NEW", price: 500000, ko: { title: "시계" } }, "ip");
    await addPhoto("SHOP_ITEM", sLux.item.id);
    expect((await svc.content.getContent(seller1, "SHOP_ITEM", sLux.item.id)).missing).toEqual([{ key: "authCertified", label: "명품 정품 감정 확인", operatorOnly: true }]);
    expect((await svc.content.transitionContent(seller1, "SHOP_ITEM", sLux.item.id, "submit", undefined, "ip")).status).toBe("pending");
    expect(await code(svc.content.transitionContent(admin, "SHOP_ITEM", sLux.item.id, "approve", undefined, "ip"))).toBe("CONTENT_INCOMPLETE");
    const lux = await svc.content.createContent(admin, "SHOP_ITEM", { cat: "luxury", cond: "NEW", price: 990000, ko: { title: "가방" } }, "ip");
    expect(lux.item).toMatchObject({ sellerType: "PLATFORM", sellerId: null, official: true });
    await addPhoto("SHOP_ITEM", lux.item.id);
    expect(await code(svc.content.transitionContent(admin, "SHOP_ITEM", lux.item.id, "approve", undefined, "ip"))).toBe("CONTENT_INCOMPLETE"); // authenticity
    await svc.content.updateContent(admin, "SHOP_ITEM", lux.item.id, { authCertified: true }, "ip");
    expect((await svc.content.transitionContent(admin, "SHOP_ITEM", lux.item.id, "approve", undefined, "ip")).status).toBe("approved");
    // 공개 중인 명품에서 정품 확인을 끄면 (ADMIN이라도) 승인 대기로 돌아가 고객 화면에서 내려간다
    expect((await svc.content.updateContent(admin, "SHOP_ITEM", lux.item.id, { authCertified: false }, "ip")).item.status).toBe("pending");
    expect(await code(svc.pub.getPublicContent("SHOP_ITEM", lux.item.id, "zh-CN"))).toBe("NOT_FOUND");
    // 공개 중인 생활용품을 정품 확인 없이 명품으로 바꿔도 마찬가지
    expect((await svc.content.updateContent(admin, "SHOP_ITEM", "seed_shop_x5", { cat: "luxury" }, "ip")).item.status).toBe("pending");
    // public filters
    const used = await svc.pub.listPublicContent("SHOP_ITEM", new URLSearchParams({ lang: "zh-CN", cat: "living", cond: "USED", take: "50" }));
    expect(used.items.length).toBeGreaterThan(0);
    expect(used.items.every((x) => (x as { cat: string; cond: string }).cat === "living" && (x as { cond: string }).cond === "USED")).toBe(true);
    await db.featureFlag.update({ where: { key: "autoTranslate" }, data: { enabled: false } });
  });

  it("agency: own tours / travel products only, TRAVEL template split; cannot use another agency's tour; cannot approve", async () => {
    const t = await svc.content.createContent(agency1, "TOUR", { area: "east", staffName: "小李", wechatId: "demo_travel_01", ko: { title: "섭지코지", extra: { openHours: "상시" } } }, "ip");
    expect(t.item).toMatchObject({ agencyId: agency1.agencyId, status: "draft" });
    expect(t.item.feeSplitUrl).toBeNull(); // tours have no price
    expect(await code(svc.content.createContent(agency1, "TOUR", { agencyId: "x" }, "ip"))).toBe("FORBIDDEN"); // ADMIN-only field
    const p = await svc.content.createContent(agency1, "TRAVEL_PRODUCT", { tourId: t.item.id, price: 70000, unit: "per_person", capacity: 6, minPeople: 2, ko: { title: "섭지코지 반일 투어" } }, "ip");
    const split = await svc.fees.productSplitOverview(db, agency1, "TRAVEL_PRODUCT", p.item.id);
    expect(split.current?.rows.map((x) => [x.partyCode, x.valueBp])).toEqual([["PLATFORM", 1500], ["STORE", 0]]); // TRAVEL template v2: 15% (2026-12-12)
    expect(await code(svc.content.createContent(agency2, "TRAVEL_PRODUCT", { tourId: t.item.id, price: 1000, ko: { title: "x" } }, "ip"))).toBe("TOUR_NOT_ALLOWED");
    expect(await code(svc.content.getContent(agency2, "TOUR", t.item.id))).toBe("NOT_FOUND");
    expect(await code(svc.content.updateContent(agency2, "TRAVEL_PRODUCT", p.item.id, { price: 1 }, "ip"))).toBe("NOT_FOUND");
    expect(await code(svc.fees.productSplitOverview(db, agency2, "TRAVEL_PRODUCT", p.item.id))).toBe("NOT_FOUND");
    expect(await code(svc.content.createContent(agency1, "PARTNER", { name: "x" }, "ip"))).toBe("FORBIDDEN");
    expect(await code(svc.content.updateContent(agency1, "TRAVEL_PRODUCT", p.item.id, { minPeople: 10 }, "ip"))).toBe("PEOPLE_RANGE");
    await svc.content.transitionContent(agency1, "TRAVEL_PRODUCT", p.item.id, "submit", undefined, "ip");
    expect(await code(svc.content.transitionContent(agency1, "TRAVEL_PRODUCT", p.item.id, "approve", undefined, "ip"))).toBe("FORBIDDEN");
    // interpreter reads submitted content, not drafts; never edits Korean
    expect((await svc.content.getContent(interp1, "TRAVEL_PRODUCT", p.item.id)).id).toBe(p.item.id);
    expect(await code(svc.content.getContent(interp1, "TOUR", t.item.id))).toBe("NOT_FOUND");
    expect(await code(svc.content.putContentI18n(interp1, "TRAVEL_PRODUCT", p.item.id, "ko", { title: "x" }, "ip"))).toBe("FORBIDDEN");
    // ADMIN creates a travel product only for an agency
    expect(await code(svc.content.createContent(admin, "TRAVEL_PRODUCT", { price: 1000, ko: { title: "x" } }, "ip"))).toBe("AGENCY_REQUIRED");
    // price change → warning when a FIXED split exceeds the new price
    await svc.fees.putProductSplit(db, admin, "TRAVEL_PRODUCT", p.item.id, { reason: "test", rows: [{ partyTypeId: "pt_platform", mode: "FIXED", amountWon: 60000 }] });
    const upd = await svc.content.updateContent(admin, "TRAVEL_PRODUCT", p.item.id, { price: 50000 }, "ip");
    expect(upd.warnings).toEqual(["FEE_SPLIT_EXCEEDS_PRICE"]);
    // public tour detail lists its approved products only
    const seedTour = await svc.pub.getPublicContent("TOUR", "seed_tour_1", "zh-CN");
    expect((seedTour as { products: { id: string }[] }).products.map((x) => x.id)).toEqual(["seed_travel_1"]);
    expect(seedTour).toMatchObject({ agency: { name: "梦想旅行社（示例）" }, contact: { wechatId: "demo_travel_01" } });
    expect(JSON.stringify(seedTour)).not.toContain("bankAccount");
  });

  it("advertiser: edits own partner page (→ pending), never another; AD template is empty; ADMIN creates partner pages", async () => {
    const before = await svc.content.getContent(adv1, "PARTNER", "seed_partner_1");
    expect(before.status).toBe("approved");
    expect(await code(svc.content.updateContent(adv1, "PARTNER", "seed_partner_1", { name: "새 상호" }, "ip"))).toBe("FORBIDDEN");
    const r = await svc.content.updateContent(adv1, "PARTNER", "seed_partner_1", { couponCode: "NEW10", ko: { extra: { benefitShort: "음료 무료" } } }, "ip");
    expect(r.item.status).toBe("pending");
    expect(r.item.i18n["zh-CN"]?.stale).toBe(true); // published translation flagged after the Korean change
    expect(await code(svc.content.updateContent(adv1, "PARTNER", "seed_partner_2", { couponCode: "x" }, "ip"))).toBe("NOT_FOUND");
    expect(await code(svc.content.getContent(adv2, "PARTNER", "seed_partner_1"))).toBe("NOT_FOUND");
    expect((await svc.content.listContent(adv1, "PARTNER", {})).items.map((x) => x.id)).toEqual(["seed_partner_1"]);
    expect(await code(svc.content.transitionContent(adv1, "PARTNER", "seed_partner_1", "approve", undefined, "ip"))).toBe("FORBIDDEN");
    await svc.content.transitionContent(admin, "PARTNER", "seed_partner_1", "approve", undefined, "ip");
    const np = await svc.content.createContent(admin, "PARTNER", { name: "새 카페", category: "food", area: "new_jeju" }, "ip");
    expect(np.item.i18n.ko?.title).toBe("새 카페");
    const split = await svc.fees.productSplitOverview(db, admin, "PARTNER", np.item.id);
    expect(split.current?.rows).toEqual([]);
    expect(await code(svc.content.createContent(admin, "PARTNER", { name: "x", mapUrl: "https://maps.google.com/x" }, "ip"))).toMatch(/^ZodError/);
  });

  it("content media: public only for approved content; drafts visible to owner / ADMIN only", async () => {
    const { item } = await svc.content.createContent(seller1, "SHOP_ITEM", { cat: "special", cond: "NEW", price: 1000, ko: { title: "x" } }, "ip");
    const m = await addPhoto("SHOP_ITEM", item.id);
    expect(await code(svc.media.authorizeAnyMediaRead(null, m.id))).toBe("NOT_FOUND");
    expect(await code(svc.media.authorizeAnyMediaRead(seller2, m.id))).toBe("NOT_FOUND");
    expect(await code(svc.media.authorizeAnyMediaRead(store1, m.id))).toBe("NOT_FOUND");
    expect((await svc.media.authorizeAnyMediaRead(seller1, m.id)).isPublic).toBe(false);
    const seedPhoto = await db.media.findFirstOrThrow({ where: { ownerType: "SHOP_ITEM", ownerId: "seed_shop_x3" } });
    expect((await svc.media.authorizeAnyMediaRead(null, seedPhoto.id)).isPublic).toBe(true);
    const listingPhoto = await db.media.findFirstOrThrow({ where: { ownerType: "LISTING", listingId: "seed_r1", kind: "photo" } });
    expect((await svc.media.authorizeAnyMediaRead(null, listingPhoto.id)).isPublic).toBe(true);
    expect(await code(svc.content.deleteContent(seller1, "SHOP_ITEM", "seed_shop_s2", "ip"))).toBe("DELETE_DRAFT_ONLY");
    await svc.content.deleteContent(seller1, "SHOP_ITEM", item.id, "ip");
    expect(await db.media.count({ where: { id: m.id } })).toBe(0);
  });

  it("inquiries: SHOP / TOUR / AD / LAND_REPORT / SELL_REQUEST — targets, attribution, notifications, store dashboard without commerce", async () => {
    const st = await svc.stores.createStore(admin, { name: "커머스 매장", nameZh: "商务店" }, "ip");
    const v = vid();
    await svc.scan.recordScan({ code: st.code, visitorId: v });
    expect((await svc.inq.getStoreCandidates({ visitorId: v, userId: null }, db, "zh-CN")).candidates[0]!.name).toBe("商务店");
    expect((await svc.inq.getStoreCandidates({ visitorId: v, userId: null }, db, "ko")).candidates[0]!.name).toBe("커머스 매장");
    const ctx = { visitorId: v, userId: null, ip: "8.8.8.8" };
    const base = { wechatId: `wx_c${++vseq}`, consent: true };
    const p = svc.stats.parsePeriod({});
    const dashBefore = await svc.stats.computeStoreStats(db, st.id, p, { includeCommerce: false });

    // SHOP
    const shop = await svc.inq.submitInquiry({ ...base, kind: "SHOP", targetId: "seed_shop_x3" }, ctx);
    expect(shop.inquiry).toMatchObject({ kind: "SHOP", listingId: null, target: { type: "shop_item", id: "seed_shop_x3" }, attribution: { method: "AUTO_SINGLE", storeId: st.id } });
    expect(await code(svc.inq.submitInquiry({ ...base, wechatId: "wx_zz1", kind: "SHOP", targetId: "seed_shop_1" }, ctx))).toBe("TARGET_NOT_FOUND"); // draft
    expect(await code(svc.inq.submitInquiry({ ...base, wechatId: "wx_zz2", kind: "SHOP" }, ctx))).toBe("TARGET_REQUIRED");
    expect(await code(svc.inq.submitInquiry({ ...base, wechatId: "wx_zz3", kind: "SHOP", targetId: "seed_shop_x3", moveIn: futureDay(3), stayDays: 30 }, ctx))).toBe("STAY_NOT_ALLOWED");
    // notifications: ADMIN (inquiry link) — platform item has no supplier account
    const n1 = await db.notification.findMany({ where: { relatedType: "inquiry", relatedId: shop.inquiry.id } });
    expect(new Set(n1.map((x) => x.template))).toEqual(new Set(["INQ_COMMERCE_V1"]));
    expect(n1.every((x) => !JSON.stringify(x.payload).includes(base.wechatId))).toBe(true);
    // seller item → seller1 notified too (link to the item, not the inquiry)
    await svc.content.transitionContent(admin, "SHOP_ITEM", "seed_shop_s2", "approve", undefined, "ip");
    const sel = await svc.inq.submitInquiry({ ...base, wechatId: "wx_sel1", kind: "SHOP", targetId: "seed_shop_s2" }, ctx);
    const n2 = await db.notification.findMany({ where: { relatedId: sel.inquiry.id, recipientUserId: seller1.id } });
    expect(n2.length).toBeGreaterThan(0);
    expect(String((n2[0]!.payload as Record<string, string>)["링크"])).toContain("/admin/content/shop-items/seed_shop_s2");

    // TOUR (travel product booking request)
    expect(await code(svc.inq.submitInquiry({ ...base, wechatId: "wx_t1", kind: "TOUR", targetId: "seed_travel_1", people: 2 }, ctx))).toBe("DATE_REQUIRED");
    expect(await code(svc.inq.submitInquiry({ ...base, wechatId: "wx_t2", kind: "TOUR", targetId: "seed_travel_1", date: futureDay(5), people: 11 }, ctx))).toBe("PEOPLE_OVER_CAPACITY");
    expect(await code(svc.inq.submitInquiry({ ...base, wechatId: "wx_t3", kind: "TOUR", targetId: "seed_travel_1", date: futureDay(5), people: 1 }, ctx))).toBe("PEOPLE_UNDER_MIN");
    const tour = await svc.inq.submitInquiry({ ...base, wechatId: "wx_t4", kind: "TOUR", targetId: "seed_travel_1", date: futureDay(5), people: 3 }, ctx);
    expect(tour.inquiry.target).toEqual({ type: "travel_product", id: "seed_travel_1" });
    expect(await db.notification.count({ where: { relatedId: tour.inquiry.id, recipientUserId: agency1.id } })).toBeGreaterThan(0);
    // AD
    const ad = await svc.inq.submitInquiry({ ...base, wechatId: "wx_ad1", kind: "AD", targetId: "seed_partner_2" }, ctx);
    expect(await db.notification.count({ where: { relatedId: ad.inquiry.id, recipientUserId: adv2.id } })).toBeGreaterThan(0);
    expect(await db.notification.count({ where: { relatedId: ad.inquiry.id, recipientUserId: adv1.id } })).toBe(0);

    // LAND_REPORT: land only; goes to the office (broker sees it)
    expect(await code(svc.inq.submitInquiry({ ...base, wechatId: "wx_l1", kind: "LAND_REPORT", listingId: "seed_e1" }, ctx))).toBe("LAND_ONLY");
    const land = await svc.inq.submitInquiry({ ...base, wechatId: "wx_l2", kind: "LAND_REPORT", listingId: "seed_e2", message: "想了解开发可能性" }, ctx);
    expect(land.inquiry).toMatchObject({ kind: "LAND_REPORT", listingId: "seed_e2" });
    expect((await svc.inq.listInquiries(broker1, svc.inq.parseListQuery(new URLSearchParams({ kind: "LAND_REPORT" })))).items.map((x) => x.id)).toContain(land.inquiry.id);
    // SELL_REQUEST: ADMIN only, structured details, used → defect required
    expect(await code(svc.inq.submitInquiry({ ...base, wechatId: "wx_s1", kind: "SELL_REQUEST", sell: { cat: "living", cond: "USED", title: "电饭煲", price: 20000 } }, ctx))).toBe("DEFECT_REQUIRED");
    const shopCount = await db.shopItem.count();
    // 2026-12-09: 내 물건 팔기 is 생활용품 only
    expect(await code(svc.inq.submitInquiry({ ...base, wechatId: "wx_s3", kind: "SELL_REQUEST", sell: { cat: "luxury", cond: "USED", title: "手表", price: 900000, defect: "表带磨损" } }, ctx))).toBe("CATEGORY_NOT_ALLOWED");
    const sell = await svc.inq.submitInquiry({ ...base, wechatId: "wx_s2", kind: "SELL_REQUEST", sell: { cat: "living", cond: "USED", title: "电饭煲", price: 20000, defect: "外壳有划痕" } }, ctx);
    const detail = await svc.inq.getInquiry(admin, sell.inquiry.id, "ip");
    expect(detail.details).toMatchObject({ cat: "living", cond: "USED", title: "电饭煲", price: 20000, defect: "外壳有划痕" });
    expect(await db.shopItem.count()).toBe(shopCount); // no automatic listing — the operator decides
    expect(sell.inquiry.target).toBeNull();
    expect(await db.notification.count({ where: { relatedId: sell.inquiry.id, template: "INQ_NEW_V1" } })).toBeGreaterThan(0);

    // staff views: broker never sees commerce; admin list shows the target title
    const brokerKinds = (await svc.inq.listInquiries(broker1, svc.inq.parseListQuery(new URLSearchParams({ take: "200" })))).items.map((x) => x.kind);
    expect(brokerKinds.some((k) => ["SHOP", "TOUR", "AD", "SELL_REQUEST"].includes(k))).toBe(false);
    const adminRow = (await svc.inq.listInquiries(admin, svc.inq.parseListQuery(new URLSearchParams({ kind: "TOUR" })))).items.find((x) => x.id === tour.inquiry.id);
    expect(adminRow?.target).toMatchObject({ type: "travel_product", id: "seed_travel_1", title: "성산일출봉·우도 동부 일일투어" });
    // suppliers cannot open inquiries (customer data stays with the platform)
    expect(await code(svc.inq.getInquiry(seller1 as never, sel.inquiry.id, "ip"))).toBe("FORBIDDEN");

    // store dashboard: commerce / sell requests are attributed but never counted for the store;
    // the land report counts as a real-estate inquiry (owner decision 2026-12-04) → exactly +1
    const dashAfter = await svc.stats.computeStoreStats(db, st.id, p, { includeCommerce: false });
    expect(dashAfter.inquiries).toBe(dashBefore.inquiries + 1);
    expect(await db.inquiry.count({ where: { storeId: st.id, kind: { in: ["SHOP", "TOUR", "AD"] } } })).toBe(4);
  });

  it("estate: land listings refuse building items; public sale listings show the sale price only; estate area filter", async () => {
    const broker = { ...broker1 };
    const l = await svc.listings.createListing(broker, { sec: "estate", ptype: "land", area: "other" }, "ip");
    expect(l.area).toBe("other");
    expect(await code(svc.listings.updateListing(broker, l.id, { legal: { rooms: 2 } }, "ip"))).toBe("FIELD_NOT_FOR_LAND");
    await svc.listings.updateListing(broker, l.id, { legal: { rooms: null, sale: 100000000 } }, "ip");
    expect(await code(svc.listings.updateListing(broker, l.id, { est: { rooms: 1 } }, "ip"))).toBe("VALIDATION");
    const e1 = await svc.listings.getPublicListing("seed_e1", "zh-CN");
    expect(e1.legal).toMatchObject({ dealType: "SALE", sale: 550000000, deposit: null, rent: null });
    const e2 = await svc.listings.getPublicListing("seed_e2", "zh-CN");
    expect(e2.legal).toMatchObject({ rooms: null, floorsTotal: null, mgmtFee: null });
    expect(e2.est).toMatchObject({ lot: "示例 123-4（1笔）" });
    const r1 = await svc.listings.getPublicListing("seed_r1", "zh-CN");
    expect(r1.legal.sale).toBeNull();
    const lands = await svc.listings.listPublicListings({ sec: "estate", ptype: "land", lang: "zh-CN" });
    expect(lands.items.map((x) => x!.id)).toEqual(["seed_e2"]);
    const noh = await svc.listings.listPublicListings({ sec: "estate", area: "nohyeong", lang: "zh-CN" });
    expect(noh.items.map((x) => x!.id)).toEqual(["seed_e1"]);
  });
});
