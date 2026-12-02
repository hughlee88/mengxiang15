/**
 * 호실 (properties) + 이전 자료 불러오기 + import review (2026-12-04). DB integration against a THROWAWAY database after
 * `prisma migrate deploy` + `prisma db seed`. Skipped unless M15_TEST_DATABASE_URL is set:
 *   M15_TEST_DATABASE_URL=postgresql://…/m15_test_xxx npx vitest run tests/unit/properties-import-db.test.ts
 * NOT idempotent: run against a freshly migrated + seeded database each time.
 */
import { mkdtemp, readdir, rm } from "node:fs/promises";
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
    throw e;
  }
}

async function countFiles(dir: string): Promise<number> {
  let n = 0;
  for (const e of await readdir(dir, { withFileTypes: true, recursive: true }).catch(() => [])) if (e.isFile()) n++;
  return n;
}

const UNIT_R1 = { sigungu: "제주시", addrBase: "노형동 900-1", buildingName: "모드니 하우스(예시)", ho: "601호" };

d("properties + import — DB", () => {
  let db: ReturnType<typeof import("@/server/db")["getDb"]>;
  let admin: Actor, broker1: Actor, broker3: Actor, other: Actor, interp: Actor;
  let svc: {
    listings: typeof import("@/server/listings/service");
    imp: typeof import("@/server/listings/import");
    props: typeof import("@/server/properties/service");
    media: typeof import("@/server/media/service");
    refs: typeof import("@/server/media/refs");
    jobs: typeof import("@/server/translate/jobs");
    content: typeof import("@/server/content/service");
    storage: typeof import("@/server/storage");
  };
  let draft1 = ""; // office 1 draft of seed_r1's unit, never approved
  let draftO = ""; // other office's draft of the same unit

  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(os.tmpdir(), "m15-test-storage-"));
    process.env.STORAGE_DIR = storageDir;
    db = (await import("@/server/db")).getDb();
    svc = {
      listings: await import("@/server/listings/service"),
      imp: await import("@/server/listings/import"),
      props: await import("@/server/properties/service"),
      media: await import("@/server/media/service"),
      refs: await import("@/server/media/refs"),
      jobs: await import("@/server/translate/jobs"),
      content: await import("@/server/content/service"),
      storage: await import("@/server/storage"),
    };
    svc.jobs.setTranslationScheduler(() => {});
    const u = async (email: string) => {
      const x = await db.user.findUniqueOrThrow({ where: { email } });
      return { id: x.id, role: x.role, officeId: x.officeId } as Actor;
    };
    admin = await u("admin@m15.local");
    broker1 = await u("broker1@m15.local");
    broker3 = await u("broker3@m15.local");
    interp = await u("interp1@m15.local");
    const o3 = await db.brokerOffice.create({ data: { name: "세 번째 사무소", addr: "제주시", tel: "064", regNo: "x3", brokerName: "최" } });
    const ob = await db.user.create({ data: { email: `other_${Date.now()}@m15.local`, role: "BROKER", officeId: o3.id, name: "other" } });
    other = { id: ob.id, role: "BROKER", officeId: o3.id };
  });
  afterAll(async () => {
    await db?.$disconnect();
    if (storageDir) await rm(storageDir, { recursive: true, force: true });
  });

  it("find-or-create by normalized address is idempotent (spelling variants, concurrent creates)", async () => {
    const a = await svc.listings.createListing(broker1, { sec: "rent", property: UNIT_R1 }, "ip");
    draft1 = a.id;
    expect(a.property?.id).toBe("seed_prop_r1");
    expect(a.property?.propertyNo).toMatch(/^P-\d{5}$/);
    const b = await svc.listings.createListing(other, { sec: "rent", property: { addrBase: "제주특별자치도 제주시 노형동 900-1번지", buildingName: "모드니하우스(예시)", ho: "601" } }, "ip");
    draftO = b.id;
    expect(b.property?.id).toBe("seed_prop_r1");
    // a brand-new unit created twice in parallel → one row
    const input = { addrBase: "노형동 999-9", buildingName: "동시빌", ho: "101호" };
    const [p1, p2] = await Promise.all([
      db.$transaction((tx) => svc.props.findOrCreateProperty(tx, broker1.id, input)),
      db.$transaction((tx) => svc.props.findOrCreateProperty(tx, other.id, { ...input, ho: "101", buildingName: "동시 빌" })),
    ]);
    expect(p1.id).toBe(p2.id);
    expect(await db.property.count({ where: { normalizedKey: p1.normalizedKey } })).toBe(1);
    expect(await code(db.$transaction((tx) => svc.props.findOrCreateProperty(tx, broker1.id, { addrBase: "  " })))).toBe("PROPERTY_ADDR_REQUIRED");
    // identity is immutable
    await expect(db.$executeRawUnsafe(`UPDATE properties SET normalized_key = 'x|y||1', building_key = 'x|y|' WHERE id = '${p1.id}'`)).rejects.toThrow(/IMMUTABLE_PROPERTY_KEY/);
    // unlink / relink by id
    const un = await svc.listings.updateListing(broker1, draft1, { property: null }, "ip");
    expect(un.property).toBeNull();
    const re = await svc.listings.updateListing(broker1, draft1, { propertyId: "seed_prop_r1" }, "ip");
    expect(re.property?.propertyNo).toBe(a.property?.propertyNo);
    expect(await code(svc.listings.updateListing(broker1, draft1, { propertyId: "nope" }, "ip"))).toBe("PROPERTY_NOT_FOUND");
  });

  it("search + history: approved-at-least-once of all offices, own drafts; never other offices' drafts", async () => {
    const s = await svc.props.searchProperties(other, "모드니 601");
    const hit = s.items.find((x) => x.id === "seed_prop_r1")!;
    expect(hit).toBeTruthy();
    // seed_r1 + seed_r1_prev (other office, hidden, approved once) + own draft; NOT office 1's draft
    expect(hit.listingCount).toBe(3);
    expect(hit.building.unitCount).toBe(1);
    expect((await svc.props.searchProperties(broker1, hit.propertyNo)).items.map((x) => x.id)).toEqual(["seed_prop_r1"]);
    // F2: concatenated building + unit; F3: full address with 시·도 / 시·군·구 (stripped like the key builder)
    const found = async (q: string) => (await svc.props.searchProperties(broker1, q)).items.map((x) => x.id);
    expect(await found("모드니하우스601호")).toContain("seed_prop_r1");
    expect(await found("모드니하우스601")).toContain("seed_prop_r1");
    expect(await found("제주특별자치도 제주시 노형동 900-1 모드니하우스 601호")).toContain("seed_prop_r1");
    expect(await found("제주시 노형동 900-1번지 모드니하우스 6층 601호")).toContain("seed_prop_r1");
    expect(await found("제주시")).toContain("seed_prop_r1"); // region-only → sigungu column
    expect(await found("모드니하우스602호")).not.toContain("seed_prop_r1");
    expect(await found("제주특별자치도 제주시 노형동 900-1 모드니하우스 602호")).not.toContain("seed_prop_r1");
    const det = await svc.props.getProperty(other, "seed_prop_r1");
    const ids = det.listings.map((x) => x.listingId);
    expect(ids).toContain("seed_r1");
    expect(ids).toContain("seed_r1_prev");
    expect(ids).toContain(draftO);
    expect(ids).not.toContain(draft1);
    expect(det.listings[0]!.listingId).toBe("seed_r1"); // master first
    expect(det.listings[0]!.isMaster).toBe(true);
    expect(det.property.masterListingId).toBe("seed_r1");
    const prev = det.listings.find((x) => x.listingId === "seed_r1_prev")!;
    expect(prev.officeName).toContain("한라");
    expect(prev.rent).toBe(800000);
    expect(await code(svc.props.getProperty(interp, "seed_prop_r1"))).toBe("FORBIDDEN");
    expect((await svc.props.getProperty(admin, "seed_prop_r1")).listings.map((x) => x.listingId)).toContain(draft1);
    // another office may preview media of an approved-once listing (to choose what to import)
    const m = await db.media.findFirstOrThrow({ where: { listingId: "seed_r1_prev" } });
    expect((await svc.media.authorizeMediaRead(other, m.id)).isPublic).toBe(false);
    const dm = await db.media.create({ data: { id: "m_draft1_x", listingId: draft1, ownerType: "LISTING", ownerId: draft1, category: "room", kind: "photo", storageKey: `listings/${draft1}/x.jpg`, mime: "image/jpeg", sizeBytes: 1, processStatus: "ready", uploadedBy: broker1.id } });
    expect(await code(svc.media.authorizeMediaRead(other, dm.id))).toBe("NOT_FOUND");
    await db.media.delete({ where: { id: dm.id } });
  });

  it("suggestions on GET /api/listings/:id (sameUnit; importable only)", async () => {
    const l = await svc.listings.getListing(other, draftO);
    expect(l.propertySuggestions!.sameUnit.map((x) => x.listingId)).toEqual(["seed_r1", "seed_r1_prev"]);
    expect(l.propertySuggestions!.sameUnit[0]).toMatchObject({ listingNo: expect.stringMatching(/^R-/), isMaster: true, hasPublishedZh: true });
    expect(l.propertySuggestions!.sameUnit[0]!.mediaCount).toBeGreaterThan(0);
    expect(l.propertySuggestions!.sameBuilding).toEqual([]);
    const mine = await svc.listings.getListing(broker1, draft1);
    expect(mine.propertySuggestions!.sameUnit.map((x) => x.listingId)).toEqual(["seed_r1", "seed_r1_prev"]);
    expect((await svc.listings.getListing(interp, "seed_r1")).propertySuggestions).toBeNull();
  });

  it("cross-office import permissions", async () => {
    const all = { media: false, legalFixed: false, terms: true, text: false, translations: false };
    // office 1's never-approved draft is not importable for another office (404, id not confirmed)
    expect(await code(svc.imp.importFromListing(other, draftO, { sourceListingId: draft1, parts: all }, "ip"))).toBe("NOT_FOUND");
    // nor may another office write into office 1's listing
    expect(await code(svc.imp.importFromListing(other, draft1, { sourceListingId: "seed_r1", parts: all }, "ip"))).toBe("NOT_FOUND");
    expect(await code(svc.imp.importFromListing(interp, draft1, { sourceListingId: "seed_r1", parts: all }, "ip"))).toBe("FORBIDDEN");
    // source of another unit / building
    expect(await code(svc.imp.importFromListing(broker1, draft1, { sourceListingId: "seed_r2", parts: all }, "ip"))).toBe("SOURCE_NOT_SAME_PROPERTY");
    // target must be a draft with a property
    expect(await code(svc.imp.importFromListing(broker1, "seed_r1", { sourceListingId: "seed_r1_prev", parts: all }, "ip"))).toBe("IMPORT_TARGET_NOT_DRAFT");
    const noProp = await svc.listings.createListing(broker1, { sec: "rent" }, "ip");
    expect(await code(svc.imp.importFromListing(broker1, noProp.id, { sourceListingId: "seed_r1", parts: all }, "ip"))).toBe("PROPERTY_REQUIRED");
    await expect(svc.imp.importFromListing(broker1, draft1, { sourceListingId: "seed_r1", parts: { ...all, terms: false } }, "ip")).rejects.toThrow(/하나 이상/);
  }, 30_000);

  it("same-unit import: shared media (no file copy), fixed legal only, translations reused, gates", async () => {
    const before = await countFiles(storageDir);
    const r = await svc.imp.importFromListing(other, draftO, { sourceListingId: "seed_r1", parts: { media: true, legalFixed: true, terms: true, text: true, translations: true } }, "ip");
    expect(await countFiles(storageDir)).toBe(before); // nothing copied / transcoded
    const src = await db.media.findMany({ where: { listingId: "seed_r1" } });
    const tgt = await db.media.findMany({ where: { listingId: draftO } });
    expect(tgt).toHaveLength(src.length);
    expect(new Set(tgt.map((m) => m.storageKey))).toEqual(new Set(src.map((m) => m.storageKey)));
    expect(tgt.filter((m) => m.category === "defects").map((m) => m.noteZh).sort()).toEqual(src.filter((m) => m.category === "defects").map((m) => m.noteZh).sort());
    expect(tgt.every((m) => m.flag === null && m.processStatus === "ready")).toBe(true);
    // legal: fixed copied, deal terms not
    const l = await db.listing.findUniqueOrThrow({ where: { id: draftO } });
    const s = await db.listing.findUniqueOrThrow({ where: { id: "seed_r1" } });
    expect(l.addr).toBe(s.addr);
    expect(l.floor).toBe(s.floor);
    expect(l.minMonths).toBe(s.minMonths);
    expect(l.rent).toBeNull();
    expect(l.deposit).toBeNull();
    expect(l.moveIn).toBeNull();
    expect(l.importedFromId).toBe("seed_r1");
    expect(l.importScope).toBe("unit");
    expect(l.importReview).toBe("REQUIRED");
    // translations: identical Korean → reused as is, but the TARGET office (office 3) has no published zh-CN office
    // translation → imported as "reviewed", never published (F1; the publish gate would reject it)
    const zh = (r.report.translations as { lang: string; kept: boolean; reviewStatus: string; officeTranslationMissing: string[] }[]).find((x) => x.lang === "zh-CN")!;
    expect(zh).toMatchObject({ kept: true, reviewStatus: "reviewed" });
    expect(zh.officeTranslationMissing.sort()).toEqual(["office.addr", "office.brokerName", "office.name"]);
    expect(r.report.officeTranslationMissing).toEqual([{ lang: "zh-CN", fields: zh.officeTranslationMissing }]);
    expect(r.listing.i18n["zh-CN"]!.reviewStatus).toBe("reviewed");
    expect(await db.listingI18n.count({ where: { listingId: draftO, reviewStatus: "published", lang: { not: "ko" } } })).toBe(0);
    expect(r.listing.importInfo).toMatchObject({ sourceListingId: "seed_r1", scope: "unit", review: { status: "REQUIRED" }, siblingMediaPending: 0 });
    expect(r.listing.legalConfirmation.required).toBe(true);
    expect(await db.auditLog.count({ where: { action: "listing.import", targetId: draftO } })).toBe(1);

    // Korean value edited later → only that field must be re-translated
    await svc.listings.updateListing(other, draftO, { legal: { floor: "7층", rent: 900000, deposit: 1000000, mgmtFee: 70000, moveIn: "즉시 입주" } }, "ip");
    let g = await svc.listings.getListing(other, draftO);
    const stale = g.translationMissing["zh-CN"].filter((x) => x.reason === "stale").map((x) => x.key);
    expect(stale).toEqual(["floor"]);
    expect(g.translationMissing["zh-CN"].some((x) => x.key === "moveIn" && x.reason === "missing")).toBe(true);
    const zhRow = g.i18n["zh-CN"]!;
    const put = (fields: Record<string, string>, extra: Record<string, unknown> = {}) =>
      svc.listings.putListingI18n(admin, draftO, "zh-CN", { title: zhRow.title, desc: zhRow.desc, tags: zhRow.tags, fields, reviewStatus: "published", ...extra }, "ip");
    // office translation of office 3 is missing too; publish the office first so only the listing fields matter
    await db.officeI18n.create({ data: { officeId: other.officeId!, lang: "zh_CN", name: "第三事务所", addr: "济州市", brokerName: "崔", reviewStatus: "published" } });
    const e1 = await code(put({ ...zhRow.fields, moveIn: "随时" }));
    expect(e1).toBe("TRANSLATION_INCOMPLETE"); // floor still translated from 6층
    // the translator confirms the (unchanged) floor translation is still right → publishable
    expect((await put({ ...zhRow.fields, moveIn: "随时" }, { confirmFields: ["floor"] })).i18n["zh-CN"]!.reviewStatus).toBe("published");
    await svc.listings.updateListing(other, draftO, { legal: { floor: "8층" } }, "ip");
    g = await svc.listings.getListing(other, draftO);
    expect(g.translationMissing["zh-CN"].filter((x) => x.reason === "stale").map((x) => x.key)).toEqual(["floor"]);
    const zh2 = g.i18n["zh-CN"]!;
    await svc.listings.putListingI18n(admin, draftO, "zh-CN", { title: zh2.title, desc: zh2.desc, tags: zh2.tags, fields: { ...zh2.fields, floor: "8楼" }, reviewStatus: "published" }, "ip");

    // legal confirmation gate: the broker's legal save above confirmed; a new import resets it
    await svc.imp.importFromListing(other, draftO, { sourceListingId: "seed_r1_prev", parts: { media: false, legalFixed: true, terms: false, text: false, translations: false } }, "ip");
    expect(await code(svc.listings.transitionListing(other, draftO, "submit", undefined, "ip"))).toBe("LEGAL_NOT_CONFIRMED");
    expect(await code(svc.imp.confirmLegal(admin, draftO, "ip"))).toBe("FORBIDDEN");
    expect(await code(svc.imp.confirmLegal(broker1, draftO, "ip"))).toBe("NOT_FOUND");
    expect((await svc.imp.confirmLegal(other, draftO, "ip")).legalConfirmation.required).toBe(false);
    const sub = await svc.listings.transitionListing(other, draftO, "submit", undefined, "ip");
    expect(sub.status).toBe("pending");
    // admin notification mentions the import review
    expect(await db.notification.count({ where: { template: "LISTING_IMPORT_REVIEW_V1", relatedId: draftO } })).toBeGreaterThan(0);
    const q = await svc.content.approvalQueue(admin);
    expect(q.items.find((i) => i.id === draftO)?.needsImportReview).toBe(true);

    // approve blocked until the ADMIN review is complete
    expect(await code(svc.listings.transitionListing(admin, draftO, "approve", undefined, "ip"))).toBe("IMPORT_REVIEW_REQUIRED");
    // ADMIN may edit imported legal fields only while REQUIRED (audit-logged); the broker must confirm again
    expect(await code(svc.listings.updateListing(admin, "seed_r2", { legal: { floor: "4층" } }, "ip"))).toBe("FORBIDDEN");
    const ed = await svc.listings.updateListing(admin, draftO, { legal: { parking: "2대" }, terms: { minMonths: 3 } }, "ip");
    expect(ed.legal.parking).toBe("2대");
    expect(ed.status).toBe("pending");
    expect(ed.legalConfirmation.required).toBe(true);
    const au = await db.auditLog.findFirstOrThrow({ where: { action: "listing.edit.import_review", targetId: draftO } });
    expect(au.before).toMatchObject({ parking: "1대" });
    expect(au.after).toMatchObject({ parking: "2대" });
    expect(await code(svc.imp.completeImportReview(broker3, draftO, {}, "ip"))).toBe("FORBIDDEN");
    const done = await svc.imp.completeImportReview(admin, draftO, { note: "확인함" }, "ip");
    expect(done.importInfo!.review).toMatchObject({ status: "DONE", note: "확인함" });
    expect(await code(svc.listings.updateListing(admin, draftO, { legal: { parking: "3대" } }, "ip"))).toBe("FORBIDDEN");
    expect(await code(svc.listings.transitionListing(admin, draftO, "approve", undefined, "ip"))).toBe("LEGAL_NOT_CONFIRMED");
    await svc.imp.confirmLegal(other, draftO, "ip");
    // F5: deal terms are never imported → editing only them keeps the review DONE
    const deal = await svc.listings.updateListing(other, draftO, { legal: { rent: 950000, deposit: 2000000, mgmtFee: 80000, moveIn: "12월 입주", dealType: "MONTHLY" } }, "ip");
    expect(deal.importReview).toBe("DONE");
    // …an imported legal value reopens it
    expect((await svc.listings.updateListing(other, draftO, { legal: { parking: "1대" } }, "ip")).importReview).toBe("REQUIRED");
    await svc.imp.completeImportReview(admin, draftO, {}, "ip");
    // a broker edit of an imported part after DONE → REQUIRED again (terms were imported first)
    await db.listing.update({ where: { id: draftO }, data: { importedParts: { media: true, legalFixed: true, terms: true, text: true, translations: true } } });
    const back = await svc.listings.updateListing(other, draftO, { terms: { minMonths: 2 } }, "ip");
    expect(back.importReview).toBe("REQUIRED");
    await svc.imp.completeImportReview(admin, draftO, {}, "ip");
    const ok = await svc.listings.transitionListing(admin, draftO, "approve", undefined, "ip");
    expect(ok.status).toBe("approved");
    expect(ok.firstApprovedAt).not.toBeNull();
    // the approved listing is now the unit's own record and suggested first
    expect((await db.property.findUniqueOrThrow({ where: { id: "seed_prop_r1" } })).masterListingId).toBe(draftO);
    const next = await svc.listings.getListing(broker1, draft1);
    expect(next.propertySuggestions!.sameUnit[0]).toMatchObject({ listingId: draftO, isMaster: true });
    // withdraw clears approvedAt but not firstApprovedAt (still importable / visible in history)
    await svc.listings.transitionListing(other, draftO, "withdraw", undefined, "ip");
    const w = await db.listing.findUniqueOrThrow({ where: { id: draftO } });
    expect(w.approvedAt).toBeNull();
    expect(w.firstApprovedAt).not.toBeNull();
    expect((await svc.props.getProperty(broker1, "seed_prop_r1")).listings.map((x) => x.listingId)).toContain(draftO);
  }, 60_000);

  it("target office WITH a published office translation: identical Korean keeps the row published (F1)", async () => {
    const zhOffice = await db.officeI18n.findFirst({ where: { officeId: broker1.officeId!, lang: "zh_CN", reviewStatus: "published" } });
    expect(zhOffice).not.toBeNull();
    const t = await svc.listings.createListing(broker1, { sec: "rent", property: UNIT_R1 }, "ip");
    const r = await svc.imp.importFromListing(broker1, t.id, { sourceListingId: "seed_r1", parts: { media: false, legalFixed: true, terms: false, text: true, translations: true } }, "ip");
    const zh = (r.report.translations as { lang: string; reviewStatus: string; officeTranslationMissing: string[] }[]).find((x) => x.lang === "zh-CN")!;
    expect(zh).toMatchObject({ reviewStatus: "published", officeTranslationMissing: [] });
    expect(r.report.officeTranslationMissing).toEqual([]);
    expect(r.listing.translationMissing["zh-CN"]).toEqual([]);
  }, 30_000);

  it("translations become draft / reviewed when the target's Korean differs", async () => {
    const t = await svc.listings.createListing(broker3, { sec: "rent", property: UNIT_R1, legal: { addr: "제주시 노형동 (다른 표기)" } }, "ip");
    await svc.listings.putListingI18n(broker3, t.id, "ko", { title: "다른 제목", desc: "", tags: [] }, "ip");
    const r = await svc.imp.importFromListing(broker3, t.id, { sourceListingId: "seed_r1", parts: { media: false, legalFixed: false, terms: false, text: false, translations: true } }, "ip");
    const zh = (r.report.translations as { lang: string; kept: boolean; reviewStatus: string; textChanged: boolean; staleFields: string[] }[])[0]!;
    expect(zh).toMatchObject({ kept: false, textChanged: true, reviewStatus: "draft" });
    expect(zh.staleFields).toContain("addr");
    const r2 = await svc.imp.importFromListing(broker3, t.id, { sourceListingId: "seed_r1", parts: { media: false, legalFixed: false, terms: false, text: true, translations: true } }, "ip");
    const zh2 = (r2.report.translations as { reviewStatus: string; textChanged: boolean; staleFields: string[] }[])[0]!;
    expect(zh2).toMatchObject({ textChanged: false, reviewStatus: "reviewed", staleFields: ["addr"] });
    expect(r2.listing.i18n["zh-CN"]!.stale).toBe(true);
  }, 30_000);

  it("building-scope import: building-common media by default, interior flagged until ADMIN confirms, no defects, no floor/direction", async () => {
    const t = await svc.listings.createListing(broker1, { sec: "rent", property: { ...UNIT_R1, ho: "701호" } }, "ip");
    expect(t.property!.id).not.toBe("seed_prop_r1");
    // the building already has exterior / map photos on seed_r1? (no) → add an exterior photo to seed_r1 for the test
    await db.media.create({ data: { id: "m_seed_r1_ext", listingId: "seed_r1", ownerType: "LISTING", ownerId: "seed_r1", category: "exterior", kind: "photo", storageKey: "listings/seed_r1/ext.jpg", thumbKey: "listings/seed_r1/ext-t.jpg", mime: "image/jpeg", sizeBytes: 10, processStatus: "ready", uploadedBy: broker1.id } });
    const g = await svc.listings.getListing(broker1, t.id);
    expect(g.propertySuggestions!.sameUnit).toEqual([]);
    const sb = g.propertySuggestions!.sameBuilding;
    expect(sb.map((x) => x.listingId)).toContain("seed_r1");
    expect(sb.find((x) => x.listingId === "seed_r1")!.unit).toEqual({ dong: null, ho: "601" });
    expect((await svc.props.searchProperties(broker1, "모드니")).items.find((x) => x.id === t.property!.id)!.building.unitCount).toBe(2);

    const r = await svc.imp.importFromListing(broker1, t.id, { sourceListingId: "seed_r1", parts: { media: true, legalFixed: true, terms: false, text: false, translations: false } }, "ip");
    expect(r.report.scope).toBe("building");
    const copied = (r.report.media as { copied: { category: string; flag: string | null }[] }).copied;
    expect(copied.map((c) => c.category)).toEqual(["exterior"]);
    const l = await db.listing.findUniqueOrThrow({ where: { id: t.id } });
    expect(l.floor).toBeNull();
    expect(l.direction).toBeNull();
    expect(l.addr).toBeNull();
    expect(l.floorsTotal).toBe(8);
    expect(l.importScope).toBe("building");

    const r2 = await svc.imp.importFromListing(broker1, t.id, { sourceListingId: "seed_r1", parts: { media: true, legalFixed: true, legalExtra: ["floor"], interiorMedia: true, terms: false, text: false, translations: false } }, "ip");
    const c2 = (r2.report.media as { copied: { id: string; category: string; flag: string | null }[]; skipped: { category: string; reason: string }[] });
    expect(c2.copied.some((c) => c.category === "defects")).toBe(false);
    expect(c2.skipped.filter((s) => s.category === "defects").every((s) => s.reason === "DEFECTS_OTHER_UNIT")).toBe(true);
    expect(c2.skipped.find((s) => s.category === "exterior")?.reason).toBe("CATEGORY_FULL");
    const interior = c2.copied.filter((c) => c.flag === "sibling_unit");
    expect(interior.length).toBeGreaterThan(0);
    expect((await db.listing.findUniqueOrThrow({ where: { id: t.id } })).floor).toBe("6층");
    expect(r2.listing.importInfo!.siblingMediaPending).toBe(interior.length);
    // hidden from customers even once approved: the media route serves only public rows
    await db.listing.update({ where: { id: t.id }, data: { status: "approved" } });
    expect(await code(svc.media.authorizeMediaRead(null, interior[0]!.id))).toBe("NOT_FOUND");
    await db.listing.update({ where: { id: t.id }, data: { status: "draft" } });
    // review cannot complete with unconfirmed sibling media; confirming is ADMIN-only
    expect(await code(svc.imp.completeImportReview(admin, t.id, {}, "ip"))).toBe("SIBLING_MEDIA_UNCONFIRMED");
    expect(await code(svc.imp.confirmSiblingMedia(broker1, t.id, { all: true }, "ip"))).toBe("FORBIDDEN");
    expect(await code(svc.imp.confirmSiblingMedia(admin, t.id, { ids: [c2.copied.find((c) => !c.flag)?.id ?? "x"] }, "ip"))).toBe("IDS_MISMATCH");
    const one = await svc.imp.confirmSiblingMedia(admin, t.id, { ids: [interior[0]!.id] }, "ip");
    expect(one.confirmed).toBe(1);
    expect(one.listing.importInfo!.siblingMediaPending).toBe(interior.length - 1);
    await svc.imp.confirmSiblingMedia(admin, t.id, { all: true }, "ip");
    expect((await svc.imp.completeImportReview(admin, t.id, {}, "ip")).importReview).toBe("DONE");
    // ADMIN may recategorize imported media while reviewing
    const ext = await db.media.findFirstOrThrow({ where: { listingId: t.id, category: "exterior" } });
    await svc.media.patchListingMedia(admin, t.id, ext.id, { category: "entrance" }, "ip");
    expect((await db.media.findUniqueOrThrow({ where: { id: ext.id } })).category).toBe("entrance");
    // a broker media change after DONE → review again
    await svc.media.reorderListingMedia(broker1, t.id, "room", (await db.media.findMany({ where: { listingId: t.id, category: "room" }, orderBy: { sort: "desc" } })).map((m) => m.id), "ip");
    expect((await db.listing.findUniqueOrThrow({ where: { id: t.id } })).importReview).toBe("REQUIRED");
  }, 60_000);

  it("deletion keeps shared storage objects until the last reference is gone", async () => {
    const storage = svc.storage.getStorage();
    const a = await svc.listings.createListing(broker1, { sec: "rent", property: { addrBase: "연동 777-7", buildingName: "공유빌", ho: "101" } }, "ip");
    const b = await svc.listings.createListing(broker1, { sec: "rent", property: { addrBase: "연동 777-7", buildingName: "공유빌", ho: "101" } }, "ip");
    // a's photo: the served file IS the kept original key (not downscaled) + a thumb
    const key = `listings/${a.id}/mshared1.jpg`;
    const thumb = `listings/${a.id}/mshared1-t.jpg`;
    await storage.put(key, new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]), "image/jpeg");
    await storage.put(thumb, new Uint8Array([0xff, 0xd8, 0xff, 4]), "image/jpeg");
    await db.media.create({ data: { id: "mshared1", listingId: a.id, ownerType: "LISTING", ownerId: a.id, category: "room", kind: "photo", storageKey: key, thumbKey: thumb, mime: "image/jpeg", sizeBytes: 6, processStatus: "ready", uploadedBy: broker1.id } });
    // same office: a never-approved draft is importable
    const r = await svc.imp.importFromListing(broker1, b.id, { sourceListingId: a.id, parts: { media: true, legalFixed: false, terms: false, text: false, translations: false } }, "ip");
    const copyId = (r.report.media as { copied: { id: string }[] }).copied[0]!.id;
    // a second copy in b would exceed nothing; delete the source media row → files kept (b references them)
    await svc.media.deleteListingMedia(broker1, a.id, "mshared1", "ip");
    expect(await storage.stat(key)).not.toBeNull();
    expect(await storage.stat(thumb)).not.toBeNull();
    // re-import is impossible now (source row gone) but b still serves the file
    expect((await db.media.findUniqueOrThrow({ where: { id: copyId } })).storageKey).toBe(key);
    // delete the last reference (listing b) → files removed
    await svc.listings.deleteListing(broker1, b.id, "ip");
    expect(await storage.stat(key)).toBeNull();
    expect(await storage.stat(thumb)).toBeNull();

    // listing deletion with a shared file: the other listing keeps it
    const c = await svc.listings.createListing(broker1, { sec: "rent", property: { addrBase: "연동 777-7", buildingName: "공유빌", ho: "101" } }, "ip");
    const d2 = await svc.listings.createListing(broker1, { sec: "rent", property: { addrBase: "연동 777-7", buildingName: "공유빌", ho: "101" } }, "ip");
    const key2 = `listings/${c.id}/mshared2.jpg`;
    await storage.put(key2, new Uint8Array([0xff, 0xd8, 0xff, 9]), "image/jpeg");
    await db.media.create({ data: { id: "mshared2", listingId: c.id, ownerType: "LISTING", ownerId: c.id, category: "room", kind: "photo", storageKey: key2, mime: "image/jpeg", sizeBytes: 4, processStatus: "ready", uploadedBy: broker1.id } });
    await svc.imp.importFromListing(broker1, d2.id, { sourceListingId: c.id, parts: { media: true, legalFixed: false, terms: false, text: false, translations: false } }, "ip");
    await svc.listings.deleteListing(broker1, c.id, "ip");
    expect(await storage.stat(key2)).not.toBeNull();
    await svc.listings.deleteListing(broker1, d2.id, "ip");
    expect(await storage.stat(key2)).toBeNull();

    // a live raw asset's original is never deleted through a media reference
    const rawKey = `raw/${a.id}/orig.mp4`;
    await storage.put(rawKey, new Uint8Array([0, 0, 0, 0x18]), "video/mp4");
    await db.rawAsset.create({ data: { listingId: a.id, purpose: "listing", kind: "video", originalName: "o.mp4", mime: "video/mp4", sizeBytes: BigInt(4), sha256: "0".repeat(64), storageKey: rawKey, status: "uploaded", uploadedBy: broker1.id } });
    expect((await svc.refs.deleteUnreferencedKeys([rawKey])).kept).toEqual([rawKey]);
    expect(await storage.stat(rawKey)).not.toBeNull();
  }, 60_000);
});
