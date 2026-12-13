/**
 * Broker workflow (2026-12-01): 물건 번호, 자료 올리기 (raw streaming upload), auto-translation drafts, contract
 * submission → confirm. DB integration against a THROWAWAY database that has had `prisma migrate deploy` +
 * `prisma db seed`. Skipped unless M15_TEST_DATABASE_URL is set:
 *   M15_TEST_DATABASE_URL=postgresql://…/m15_test_xxx npx vitest run tests/unit/w1-broker-flow-db.test.ts
 * Never point it at a real database (it changes settings, feature flags, offices and the seed inquiry).
 * NOT idempotent: run against a freshly migrated + seeded database each time.
 */
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiError } from "@/server/errors";
import type { Actor } from "@/server/rbac/ownership";

const URL = process.env.M15_TEST_DATABASE_URL;
const d = URL ? describe : describe.skip;

// services use getDb() / getStorage() lazily → point them at the throwaway DB and a temp storage dir
let storageDir = "";
if (URL) process.env.DATABASE_URL = URL;

async function code(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    if (e instanceof ApiError) return e.code;
    if (e instanceof Error) return /IMMUTABLE_\w+/.exec(e.message)?.[0] ?? e.constructor.name + ":" + e.message.slice(0, 200);
    throw e;
  }
}

/** a body stream delivered in small chunks (like a browser upload) */
function streamOf(bytes: Uint8Array, chunk = 7000): ReadableStream<Uint8Array> {
  let o = 0;
  return new ReadableStream({
    pull(c) {
      if (o >= bytes.length) return c.close();
      c.enqueue(bytes.slice(o, o + chunk));
      o += chunk;
    },
  });
}
function fileBytes(head: number[] | string, size: number, fill = 0x41) {
  const b = new Uint8Array(size).fill(fill);
  b.set(typeof head === "string" ? [...head].map((c) => c.charCodeAt(0)) : head);
  return b;
}
const JPEG = (size: number, fill?: number) => fileBytes([0xff, 0xd8, 0xff, 0xe0], size, fill);
const PDF = (size: number) => fileBytes("%PDF-1.7\n", size);
const MP4 = (size: number) => fileBytes([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d], size);
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

d("broker workflow — DB", () => {
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let admin: Actor, broker1: Actor, broker2: Actor, otherBroker: Actor, interp: Actor;
  let svc: {
    listings: typeof import("@/server/listings/service");
    raw: typeof import("@/server/raw/service");
    jobs: typeof import("@/server/translate/jobs");
    tr: typeof import("@/server/translate");
    subs: typeof import("@/server/contracts/submissions");
    offices: typeof import("@/server/offices");
    settings: typeof import("@/server/settings");
  };
  let draftId = "";

  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(os.tmpdir(), "m15-test-storage-"));
    process.env.STORAGE_DIR = storageDir;
    db = (await import("@/server/db")).getDb();
    svc = {
      listings: await import("@/server/listings/service"),
      raw: await import("@/server/raw/service"),
      jobs: await import("@/server/translate/jobs"),
      tr: await import("@/server/translate"),
      subs: await import("@/server/contracts/submissions"),
      offices: await import("@/server/offices"),
      settings: await import("@/server/settings"),
    };
    svc.jobs.setTranslationScheduler(() => {}); // run jobs explicitly in the tests
    const u = async (email: string) => {
      const x = await db.user.findUniqueOrThrow({ where: { email } });
      return { id: x.id, role: x.role, officeId: x.officeId, storeId: x.storeId } as Actor;
    };
    admin = await u("admin@m15.local");
    broker1 = await u("broker1@m15.local");
    broker2 = await u("broker2@m15.local");
    interp = await u("interp1@m15.local");
    const office2 = await db.brokerOffice.create({ data: { name: "다른 사무소", addr: "제주시", tel: "064", regNo: "x", brokerName: "이" } });
    const ob = await db.user.create({ data: { email: `other_${Date.now()}@m15.local`, role: "BROKER", officeId: office2.id, name: "other" } });
    otherBroker = { id: ob.id, role: "BROKER", officeId: office2.id };
  });
  afterAll(async () => {
    await db?.$disconnect();
    if (storageDir) await rm(storageDir, { recursive: true, force: true });
  });

  // ───────────── B. 물건 번호 ─────────────
  it("B: seed listings were backfilled; a new listing gets the next R- number; immutable; lookup + search keep access rules", async () => {
    const seed = await db.listing.findUniqueOrThrow({ where: { id: "seed_r1" } });
    expect(seed.listingNo).toMatch(/^R-\d{5}$/);
    const created = await svc.listings.createListing(broker1, { sec: "rent" }, "ip");
    draftId = created.id;
    expect(created.listingNo).toMatch(/^R-\d{5,}$/);
    expect(Number(created.listingNo.slice(2))).toBeGreaterThan(Number(seed.listingNo.slice(2)));
    expect(await code(db.$executeRawUnsafe(`UPDATE listings SET listing_no = 'R-99999' WHERE id = '${draftId}'`))).toBe("IMMUTABLE_LISTING_NO");
    expect(await code(db.$executeRawUnsafe(`UPDATE listings SET sec = 'estate' WHERE id = '${draftId}'`))).toBe("IMMUTABLE_LISTING_NO");
    expect(await code(db.$executeRawUnsafe(`INSERT INTO listings (id, listing_no, sec, office_id, created_by, updated_at) VALUES ('bad', 'E-00001', 'rent', 'seed_office_1', 'x', now())`))).toMatch(/check|listing_no_format/i);

    const lower = created.listingNo.toLowerCase().replace("-", "").replace(/^r0+/, "r");
    expect((await svc.listings.getListingByNo(broker1, lower)).id).toBe(draftId);
    expect(await code(svc.listings.getListingByNo(otherBroker, created.listingNo))).toBe("NOT_FOUND");
    expect(await code(svc.listings.getListingByNo(interp, created.listingNo))).toBe("NOT_FOUND"); // draft
    expect(await code(svc.listings.getListingByNo(admin, "R-99998"))).toBe("NOT_FOUND");
    const found = await svc.listings.listListings(broker1, { q: created.listingNo });
    expect(found.items.map((i) => i.id)).toEqual([draftId]);
    expect(found.items[0]!.listingNo).toBe(created.listingNo);
    expect((await svc.listings.listListings(otherBroker, { q: created.listingNo })).items).toEqual([]);
    // public card / detail carry the number
    const pub = await svc.listings.getPublicListing("seed_r1", "zh-CN");
    expect(pub.listingNo).toBe(seed.listingNo);
    const cards = await svc.listings.listPublicListings({ sec: "rent", lang: "zh-CN" });
    expect(cards.items.every((c) => /^R-\d{5}$/.test(c!.listingNo))).toBe(true);
  });

  // ───────────── C. 자료 올리기 ─────────────
  it("C: streaming upload — magic bytes, sha256, duplicate, size limit mid-stream, incomplete body, permissions", async () => {
    const photo = JPEG(150_000);
    const r = await svc.raw.uploadRawAsset(broker1, draftId, { body: streamOf(photo), name: "방%20사진.jpg", contentLength: photo.length, contentType: "image/jpeg" }, "ip");
    expect(r.duplicate).toBe(false);
    expect(r.asset).toMatchObject({ kind: "photo", mime: "image/jpeg", sizeBytes: 150_000, sha256: sha(photo), status: "uploaded", purpose: "listing" });
    const row = await db.rawAsset.findUniqueOrThrow({ where: { id: r.asset.id } });
    expect((await stat(path.join(storageDir, row.storageKey))).size).toBe(150_000);
    // same bytes again → existing row, new copy discarded
    const again = await svc.raw.uploadRawAsset(broker2, draftId, { body: streamOf(photo), name: "copy.jpg", contentLength: null, contentType: null }, "ip");
    expect(again).toMatchObject({ duplicate: true, asset: { id: r.asset.id } });
    // pdf as listing document, jpg marked as document, mp4 video (no Content-Length)
    expect((await svc.raw.uploadRawAsset(broker1, draftId, { body: streamOf(PDF(5000)), name: "등기부.pdf", contentLength: 5000, contentType: "application/pdf" }, "ip")).asset.kind).toBe("document");
    expect((await svc.raw.uploadRawAsset(broker1, draftId, { body: streamOf(JPEG(3000, 0x42)), name: "법정표시.jpg", contentLength: null, contentType: "image/jpeg", kindHint: "document" }, "ip")).asset.kind).toBe("document");
    const video = await svc.raw.uploadRawAsset(broker1, draftId, { body: streamOf(MP4(400_000)), name: "원본.mp4", contentLength: null, contentType: "video/mp4" }, "ip");
    expect(video.asset.kind).toBe("video");
    // wrong type
    expect(await code(svc.raw.uploadRawAsset(broker1, draftId, { body: streamOf(fileBytes("<html><script>", 500)), name: "x.jpg", contentLength: 500, contentType: "image/jpeg" }, "ip"))).toBe("UNSUPPORTED_TYPE");
    expect(await code(svc.raw.uploadRawAsset(broker1, draftId, { body: streamOf(MP4(500)), name: "x.mp4", contentLength: 500, contentType: "video/mp4", purpose: "contract" }, "ip"))).toBe("UNSUPPORTED_TYPE");
    expect(await code(svc.raw.uploadRawAsset(broker1, draftId, { body: streamOf(new Uint8Array(0)), name: "e", contentLength: null, contentType: null }, "ip"))).toBe("EMPTY_FILE");
    // multipart is refused (must be the raw file)
    expect(await code(svc.raw.uploadRawAsset(broker1, draftId, { body: streamOf(photo), name: "x", contentLength: null, contentType: "multipart/form-data; boundary=x" }, "ip"))).toBe("BAD_CONTENT_TYPE");
    // limit from settings, enforced while streaming (no Content-Length) and up front (Content-Length)
    await svc.settings.setSetting(db, "raw.maxBytes.photo", 100_000, admin, { reason: "test" });
    const before = (await readdir(path.join(storageDir, "raw", draftId))).length;
    expect(await code(svc.raw.uploadRawAsset(broker1, draftId, { body: streamOf(JPEG(120_000, 0x43)), name: "big.jpg", contentLength: null, contentType: null }, "ip"))).toBe("FILE_TOO_LARGE");
    expect(await code(svc.raw.uploadRawAsset(broker1, draftId, { body: streamOf(JPEG(120_000, 0x43)), name: "big.jpg", contentLength: 120_000, contentType: null }, "ip"))).toBe("FILE_TOO_LARGE");
    expect((await readdir(path.join(storageDir, "raw", draftId))).length).toBe(before); // nothing left behind (no temp files)
    await svc.settings.setSetting(db, "raw.maxBytes.photo", 52428800, admin, { reason: "test restore" });
    // declared length ≠ received → incomplete, removed
    expect(await code(svc.raw.uploadRawAsset(broker1, draftId, { body: streamOf(JPEG(1000, 0x44)), name: "cut.jpg", contentLength: 2000, contentType: null }, "ip"))).toBe("UPLOAD_INCOMPLETE");
    expect((await readdir(path.join(storageDir, "raw", draftId))).length).toBe(before);
    // permissions
    expect(await code(svc.raw.uploadRawAsset(interp, draftId, { body: streamOf(photo), name: "x", contentLength: null, contentType: null }, "ip"))).toBe("FORBIDDEN");
    expect(await code(svc.raw.uploadRawAsset(otherBroker, draftId, { body: streamOf(photo), name: "x", contentLength: null, contentType: null }, "ip"))).toBe("NOT_FOUND");
    expect(await code(svc.raw.listRawAssets(otherBroker, draftId))).toBe("NOT_FOUND");
    expect(await code(svc.raw.listRawAssets(interp, draftId))).toBe("FORBIDDEN");
    const list = await svc.raw.listRawAssets(broker2, draftId);
    expect(list.items.map((i) => i.kind).sort()).toEqual(["document", "document", "photo", "video"]);
    expect(list.limits).toEqual({ video: 2147483648, photo: 52428800, document: 31457280 });
    // upload-url: proxy mode now; size pre-check
    const url = await svc.raw.getRawUploadUrl(broker1, draftId, { name: "a b.mov", size: 10_000_000, contentType: "video/quicktime" });
    expect(url).toMatchObject({ mode: "proxy", method: "PUT", kind: "video", maxBytes: 2147483648 });
    expect(url.url).toBe(`/api/listings/${draftId}/raw?name=a+b.mov`);
    expect(await code(svc.raw.getRawUploadUrl(broker1, draftId, { name: "x.pdf", size: 40 * 1024 * 1024, contentType: "application/pdf" }))).toBe("FILE_TOO_LARGE");
    expect(await code(svc.raw.getRawUploadUrl(otherBroker, draftId, { name: "x", size: 1 }))).toBe("NOT_FOUND");
  });

  it("C: download (documents PII-logged), delete rules, promote (photo ok, video kind checked, ADMIN only)", async () => {
    const items = (await svc.raw.listRawAssets(admin, draftId)).items;
    const doc = items.find((i) => i.originalName === "등기부.pdf")!;
    const photo = items.find((i) => i.kind === "photo")!;
    const video = items.find((i) => i.kind === "video")!;
    const pii0 = await db.piiAccessLog.count({ where: { targetType: "raw_asset", targetId: doc.id } });
    await svc.raw.authorizeRawDownload(broker2, doc.id, "ip");
    await svc.raw.authorizeRawDownload(broker1, photo.id, "ip");
    expect(await db.piiAccessLog.count({ where: { targetType: "raw_asset", targetId: doc.id } })).toBe(pii0 + 1);
    expect(await db.piiAccessLog.count({ where: { targetType: "raw_asset", targetId: photo.id } })).toBe(0);
    expect(await code(svc.raw.authorizeRawDownload(otherBroker, doc.id, "ip"))).toBe("NOT_FOUND");
    expect(await code(svc.raw.authorizeRawDownload(interp, doc.id, "ip"))).toBe("FORBIDDEN");

    // promote: broker cannot; video into a photo category → WRONG_MEDIA_KIND (video promotion + transcoding:
    // media-pipeline-db.test.ts); photo → media (category limits), raw in_use
    expect(await code(svc.raw.promoteRawAsset(broker1, photo.id, { category: "room" }, "ip"))).toBe("FORBIDDEN");
    expect(await code(svc.raw.promoteRawAsset(admin, video.id, { category: "room" }, "ip"))).toBe("WRONG_MEDIA_KIND");
    expect(await code(svc.raw.promoteRawAsset(admin, photo.id, { category: "room", trimStart: 3 }, "ip"))).toBe("VALIDATION");
    expect(await code(svc.raw.promoteRawAsset(admin, doc.id, { category: "room" }, "ip"))).toBe("NOT_PROMOTABLE");
    expect(await code(svc.raw.promoteRawAsset(admin, photo.id, { category: "main" }, "ip"))).toBe("WRONG_MEDIA_KIND");
    const p = await svc.raw.promoteRawAsset(admin, photo.id, { category: "defects", defectLevel: "moderate", noteZh: "墙面划痕" }, "ip");
    expect(p.asset.status).toBe("in_use");
    const m = await db.media.findUniqueOrThrow({ where: { id: p.mediaId } });
    expect(m).toMatchObject({ listingId: draftId, category: "defects", kind: "photo", defectLevel: "moderate", noteZh: "墙面划痕", sizeBytes: 150_000 });
    expect((await stat(path.join(storageDir, m.storageKey))).size).toBe(150_000);
    expect(await code(svc.raw.promoteRawAsset(admin, photo.id, { category: "room" }, "ip"))).toBe("RAW_ALREADY_IN_USE");

    // delete: in_use → 409; non-uploader broker → 403; uploader → discarded (file removed); again → 409; download → 410
    expect(await code(svc.raw.deleteRawAsset(broker1, photo.id, "ip"))).toBe("RAW_IN_USE");
    expect(await code(svc.raw.deleteRawAsset(broker2, video.id, "ip"))).toBe("FORBIDDEN");
    const vrow = await db.rawAsset.findUniqueOrThrow({ where: { id: video.id } });
    expect(await svc.raw.deleteRawAsset(broker1, video.id, "ip")).toEqual({ id: video.id, status: "discarded" });
    expect(await code(stat(path.join(storageDir, vrow.storageKey)))).toMatch(/ENOENT/);
    expect(await code(svc.raw.deleteRawAsset(admin, video.id, "ip"))).toBe("RAW_IN_USE");
    expect(await code(svc.raw.authorizeRawDownload(admin, video.id, "ip"))).toBe("RAW_DISCARDED");
    expect((await svc.raw.listRawAssets(admin, draftId)).items.some((i) => i.id === video.id)).toBe(false);
    expect((await svc.raw.listRawAssets(admin, draftId, { includeDiscarded: true })).items.some((i) => i.id === video.id)).toBe(true);
    const audit = await db.auditLog.findMany({ where: { targetType: "listing", targetId: draftId, action: { startsWith: "listing.raw." } } });
    expect(new Set(audit.map((a) => a.action))).toEqual(new Set(["listing.raw.upload", "listing.raw.promote", "listing.raw.delete"]));
  });

  // ───────────── D. auto translation ─────────────
  it("D: flag off → no jobs; flag on + no provider → jobs wait; DevTranslator → machine drafts, never published", async () => {
    await svc.listings.putListingI18n(broker1, draftId, "ko", { title: "노형동 원룸", desc: "조용한 방", tags: ["취사 가능"] }, "ip");
    expect(await db.translationJob.count({ where: { targetId: draftId } })).toBe(0);

    await db.featureFlag.update({ where: { key: "autoTranslate" }, data: { enabled: true } });
    await svc.listings.updateListing(broker1, draftId, { legal: { addr: "제주시 노형동 1", mgmtItems: "수도" } }, "ip");
    // zh-CN only — English is no longer machine-translated
    expect(await db.translationJob.findMany({ where: { targetId: draftId, status: "pending" }, select: { lang: true } })).toEqual([{ lang: "zh_CN" }]);
    svc.tr.setTranslator(new svc.tr.NoopTranslator());
    expect(await svc.jobs.runTranslationJobs({ targetId: draftId })).toMatchObject({ skipped: "translator_unavailable", claimed: 0 });
    // another save while a job waits unclaimed → no duplicate
    await svc.listings.putListingI18n(broker1, draftId, "ko", { title: "노형동 원룸 (수정)", desc: "조용한 방", tags: ["취사 가능"] }, "ip");
    expect(await db.translationJob.count({ where: { targetId: draftId, status: "pending" } })).toBe(1);

    svc.tr.setTranslator(new svc.tr.DevTranslator());
    expect(await svc.jobs.runTranslationJobs({ targetId: draftId })).toMatchObject({ claimed: 1, done: 1, failed: 0, cancelled: 0 });
    const l = await svc.listings.getListing(admin, draftId);
    expect(l.i18n["zh-CN"]).toMatchObject({ source: "machine", reviewStatus: "draft", title: "[机器翻译] 노형동 원룸 (수정)", tags: ["[机器翻译] 취사 가능"] });
    expect(l.i18n["zh-CN"]!.fields).toMatchObject({ addr: "[机器翻译] 제주시 노형동 1", mgmtItems: "[机器翻译] 수도" });
    expect(Object.keys(l.i18n).sort()).toEqual(["ko", "zh-CN"]);
    expect(await db.listingI18n.count({ where: { listingId: draftId, lang: "en" } })).toBe(0);
    // a later Korean change overwrites an unreviewed machine draft
    await svc.listings.putListingI18n(broker1, draftId, "ko", { title: "노형동 원룸 v3", desc: "조용한 방", tags: [] }, "ip");
    await svc.jobs.runTranslationJobs({ targetId: draftId });
    expect((await svc.listings.getListing(admin, draftId)).i18n["zh-CN"]).toMatchObject({ source: "machine", reviewStatus: "draft", title: "[机器翻译] 노형동 원룸 v3", machineSuggestion: null });
  });

  it("D: legacy pending en jobs (queued before English was removed) are closed as failed, never sent to the translator", async () => {
    const calls: string[] = [];
    const spy = { name: "spy", available: true, translate: async (r: { texts: readonly string[]; to: string }) => { calls.push(r.to); return r.texts.map((t) => `[spy] ${t}`); } };
    const legacy = await db.translationJob.create({ data: { targetType: "listing", targetId: draftId, lang: "en" } });
    const zhJob = await db.translationJob.create({ data: { targetType: "listing", targetId: draftId, lang: "zh_CN" } });
    const r = await svc.jobs.runTranslationJobs({ targetId: draftId, translator: spy });
    expect(r).toMatchObject({ cancelled: 1, claimed: 1, done: 1, failed: 0 });
    expect(calls).toEqual(["zh-CN"]);
    const after = await db.translationJob.findUniqueOrThrow({ where: { id: legacy.id } });
    expect(after).toMatchObject({ status: "failed", attempts: 0, lockedAt: null, error: svc.jobs.MT_LANG_DISABLED_ERROR });
    expect(after.error).toMatch(/^LANG_DISABLED/);
    expect(await db.translationJob.findUniqueOrThrow({ where: { id: zhJob.id } })).toMatchObject({ status: "done", provider: "spy" });
    expect(await db.listingI18n.count({ where: { listingId: draftId, lang: "en" } })).toBe(0);
    // cancelled even when no provider is configured (nothing is claimed then)
    const legacy2 = await db.translationJob.create({ data: { targetType: "listing", targetId: draftId, lang: "en" } });
    expect(await svc.jobs.runTranslationJobs({ targetId: draftId, translator: new svc.tr.NoopTranslator() })).toMatchObject({ skipped: "translator_unavailable", cancelled: 1, claimed: 0 });
    expect((await db.translationJob.findUniqueOrThrow({ where: { id: legacy2.id } })).status).toBe("failed");
    // the staff job status view never lists en
    expect(Object.keys(await svc.jobs.translationJobStatus(db, "listing", draftId))).toEqual(["zh-CN"]);
  });

  it("D: a human-published translation is kept; the machine result goes to machineSuggestion + stale; customers never see it", async () => {
    const before = await db.listingI18n.findUniqueOrThrow({ where: { listingId_lang: { listingId: "seed_r1", lang: "zh_CN" } } });
    expect(before).toMatchObject({ source: "human", reviewStatus: "published" });
    await svc.listings.putListingI18n(broker1, "seed_r1", "ko", { title: "노형동 풀옵션 원룸(수정)", desc: "조용한 분리형 원룸입니다.", tags: ["드림타워 도보 8분"] }, "ip");
    await svc.jobs.runTranslationJobs({ targetId: "seed_r1" });
    const zh = await db.listingI18n.findUniqueOrThrow({ where: { listingId_lang: { listingId: "seed_r1", lang: "zh_CN" } } });
    expect(zh).toMatchObject({ source: "human", reviewStatus: "published", title: before.title });
    expect(zh.sourceChangedAt).toBeInstanceOf(Date);
    expect((zh.machineSuggestion as { title: string; provider: string }).title).toBe("[机器翻译] 노형동 풀옵션 원룸(수정)");
    expect(await db.listingI18n.count({ where: { listingId: "seed_r1", lang: "en" } })).toBe(0); // no English draft any more
    // public: zh shows the human text; no machine text anywhere
    const pubZh = await svc.listings.getPublicListing("seed_r1", "zh-CN");
    expect(pubZh.text.title).toBe(before.title);
    expect(JSON.stringify(pubZh)).not.toMatch(/\[MT\]|\[机器翻译\]/);
    // the interpreter's save clears the suggestion + stale flag
    await svc.listings.putListingI18n(interp, "seed_r1", "zh-CN", { title: before.title, desc: before.desc, tags: before.tags, fields: before.fields as Record<string, string>, reviewStatus: "published" }, "ip");
    const zh2 = await db.listingI18n.findUniqueOrThrow({ where: { listingId_lang: { listingId: "seed_r1", lang: "zh_CN" } } });
    expect(zh2.machineSuggestion).toBeNull();
    expect(zh2.sourceChangedAt).toBeNull();
  });

  it("D: office source change → office drafts / suggestion; failed provider retries then fails", async () => {
    // 2026-12-13: brokers request office changes (내 정보, ADMIN approves) — the direct edit is ADMIN only now
    expect(await code(svc.offices.updateOffice(broker1, "seed_office_1", { addr: "x" }, "ip"))).toBe("CHANGE_REQUEST_REQUIRED");
    await svc.offices.updateOffice(admin, "seed_office_1", { addr: "제주시 노형동 (새 주소)" }, "ip");
    expect(await svc.jobs.runTranslationJobs({ targetType: "office", targetId: "seed_office_1" })).toMatchObject({ done: 1 });
    const rows = await db.officeI18n.findMany({ where: { officeId: "seed_office_1" } });
    const zh = rows.find((r) => r.lang === "zh_CN")!;
    expect(zh).toMatchObject({ source: "human", reviewStatus: "published" });
    expect((zh.machineSuggestion as { addr: string }).addr).toBe("[机器翻译] 제주시 노형동 (새 주소)");
    expect(rows.some((r) => r.lang === "en")).toBe(false);

    const boom = { name: "boom", available: true, translate: async () => { throw new Error("provider down"); } };
    await svc.offices.updateOffice(admin, "seed_office_1", { brokerName: "김예시2" }, "ip");
    const errSpy = console.error;
    console.error = () => {};
    try {
      for (let i = 0; i < 3; i++) await svc.jobs.runTranslationJobs({ targetType: "office", targetId: "seed_office_1", translator: boom });
    } finally {
      console.error = errSpy;
    }
    const failed = await db.translationJob.findMany({ where: { targetId: "seed_office_1", status: "failed" } });
    expect(failed).toHaveLength(1);
    expect(failed.every((j) => j.attempts === 3 && j.error === "provider down")).toBe(true);
    await db.featureFlag.update({ where: { key: "autoTranslate" }, data: { enabled: false } });
    expect(await svc.jobs.runTranslationJobs()).toMatchObject({ skipped: "flag_off" });
  });

  // ───────────── E. contract submission ─────────────
  it("E: broker submits → ADMIN rejects (reason) → broker re-submits with 계약서 사본 → ADMIN confirms → Contract snapshot + inquiry", async () => {
    const S = svc.subs;
    const body = { dealKind: "LEASE", contractDate: "2026-12-10", deposit: 1_000_000, monthlyRent: 850_000, leaseStart: "2026-12-15", leaseEnd: "2027-03-15", adFeeAmount: 300_000 };
    expect((await S.getContractSubmission(db, broker1, "seed_inq_1")).submission).toBeNull();
    expect(await code(S.submitContract(db, otherBroker, "seed_inq_1", body))).toBe("NOT_FOUND");
    expect(await code(S.submitContract(db, admin, "seed_inq_1", body))).toBe("FORBIDDEN");
    expect(await code(S.getContractSubmission(db, interp, "seed_inq_1"))).toBe("FORBIDDEN");
    expect(await code(S.submitContract(db, broker1, "seed_inq_1", { ...body, deposit: null }))).toBe("CONTRACT_FIELDS_REQUIRED");
    // 광고료 (owner decision 2026-12-12): required, whole won > 0
    expect(await code(S.submitContract(db, broker1, "seed_inq_1", { ...body, adFeeAmount: undefined }))).toBe("CONTRACT_FIELDS_REQUIRED");
    expect(await code(S.submitContract(db, broker1, "seed_inq_1", { ...body, adFeeAmount: 0 }))).toBe("AD_FEE_INVALID");

    const s1 = await S.submitContract(db, broker1, "seed_inq_1", body);
    expect(s1).toMatchObject({ status: "SUBMITTED", deposit: 1_000_000, monthlyRent: 850_000, contractDate: "2026-12-10", payable: false, document: null });
    expect(await code(S.submitContract(db, broker1, "seed_inq_1", body))).toBe("SUBMISSION_EXISTS");
    expect(await code(S.confirmContractSubmission(db, admin, "seed_inq_1", {}))).toBe("DOCUMENT_REQUIRED");
    expect(await code(S.rejectContractSubmission(db, admin, "seed_inq_1", { reason: " " }))).toMatch(/^ZodError:/);
    expect(await code(S.rejectContractSubmission(db, broker1, "seed_inq_1", { reason: "x" }))).toBe("FORBIDDEN");
    const rej = await S.rejectContractSubmission(db, admin, "seed_inq_1", { reason: "계약서 사본이 없습니다" });
    expect(rej).toMatchObject({ status: "REJECTED", rejectReason: "계약서 사본이 없습니다", editable: true });
    expect(await code(S.confirmContractSubmission(db, admin, "seed_inq_1", {}))).toBe("SUBMISSION_NOT_PENDING");

    // 계약서 사본: raw streaming upload with purpose=contract (document, private)
    const pdf = PDF(20_000);
    const up = await svc.raw.uploadRawAsset(broker1, "seed_r1", { body: streamOf(pdf), name: "임대차계약서.pdf", contentLength: pdf.length, contentType: "application/pdf", purpose: "contract" }, "ip");
    expect(up.asset).toMatchObject({ kind: "document", purpose: "contract", status: "uploaded" });
    expect((await svc.raw.listRawAssets(broker1, "seed_r1")).items.some((i) => i.id === up.asset.id)).toBe(false); // not mixed into listing originals
    expect((await svc.raw.listRawAssets(broker1, "seed_r1", { purpose: "contract" })).items.map((i) => i.id)).toEqual([up.asset.id]);
    // a listing (non-contract) upload cannot be the contract copy
    const notContract = (await svc.raw.uploadRawAsset(broker1, "seed_r1", { body: streamOf(PDF(999)), name: "x.pdf", contentLength: null, contentType: null }, "ip")).asset;
    expect(await code(S.patchContractSubmission(db, broker1, "seed_inq_1", { documentRawAssetId: notContract.id }))).toBe("DOCUMENT_INVALID");

    const re = await S.patchContractSubmission(db, broker1, "seed_inq_1", { documentRawAssetId: up.asset.id, paymentCompletedAt: null });
    expect(re).toMatchObject({ status: "SUBMITTED", rejectReason: null, reviewedBy: null, document: { id: up.asset.id, status: "in_use" } });
    expect(await code(svc.raw.deleteRawAsset(broker1, up.asset.id, "ip"))).toBe("RAW_IN_USE");
    const pii0 = await db.piiAccessLog.count({ where: { targetId: up.asset.id } });
    await svc.raw.authorizeRawDownload(admin, up.asset.id, "ip");
    expect(await db.piiAccessLog.count({ where: { targetId: up.asset.id, purpose: "contract_document_download" } })).toBe(pii0 + 1);

    const inq0 = await db.inquiry.findUniqueOrThrow({ where: { id: "seed_inq_1" } });
    const conf = await S.confirmContractSubmission(db, admin, "seed_inq_1", { note: "확인" });
    expect(conf.submission).toMatchObject({ status: "CONFIRMED", reviewedBy: admin.id, payable: false, editable: false });
    expect(conf.contract.feeRuleVersion).toBeGreaterThanOrEqual(1);
    const c = await db.contract.findUniqueOrThrow({ where: { currentForInquiryId: "seed_inq_1" } });
    // payees frozen at confirm: resolved through party-type resolvers from the inquiry / listing
    const payeeOf = (resolver: string) => conf.contract.payees?.parties.find((p) => p.resolver === resolver)?.accountId;
    expect(payeeOf("ATTRIBUTED_STORE")).toBe("seed_store_1");
    expect(payeeOf("ASSIGNED_INTERPRETER")).toBe(inq0.interpreterId);
    // 광고료 model (2026-12-12): the office pays the ad fee and gets no share → no OFFICE payee (source still recorded)
    expect(payeeOf("OFFICE")).toBeUndefined();
    expect(conf.contract.payees?.parties.map((p) => p.code).sort()).toEqual(["INTERPRETER", "PLATFORM", "STORE"]);
    expect(conf.contract.payees?.sources).toEqual({ storeId: "seed_store_1", officeId: broker1.officeId, interpreterId: inq0.interpreterId });
    expect(c).toMatchObject({ dealKind: "LEASE", deposit: BigInt(1_000_000), monthlyRent: BigInt(850_000), contractAmount: null });
    const snap = c.feeRuleSnapshot as Record<string, unknown> & { splits: { partyTypeId: string; payerSide: string; ratioBp: number }[] };
    expect(snap).not.toHaveProperty("incentive"); // consult advance / minimum guarantee removed
    expect(snap.splits.find((x) => x.partyTypeId === "pt_store" && x.payerSide === "TENANT")?.ratioBp).toBe(600);
    const inq = await db.inquiry.findUniqueOrThrow({ where: { id: "seed_inq_1" } });
    expect(inq).toMatchObject({ status: "CONTRACTED", paidAt: null, storeId: "seed_store_1", deposit: BigInt(1_000_000), monthlyRent: BigInt(850_000) });
    expect(inq.contractedAt?.toISOString()).toBe("2026-12-10T00:00:00.000Z");
    expect(await db.inquiryStatusHistory.count({ where: { inquiryId: "seed_inq_1", from: inq0.status, to: "CONTRACTED" } })).toBe(1);

    // after confirmation: broker cannot edit; ADMIN records the payment completion (with reason) → payable
    expect(await code(S.patchContractSubmission(db, broker1, "seed_inq_1", { note: "x" }))).toBe("SUBMISSION_CONFIRMED");
    expect(await code(S.confirmContractSubmission(db, admin, "seed_inq_1", {}))).toBe("CONTRACT_ALREADY_CONFIRMED");
    const future = new Date(Date.now() + 86_400_000).toISOString();
    expect(await code(S.patchContractSubmission(db, admin, "seed_inq_1", { paymentCompletedAt: future, reason: "입금 확인" }))).toBe("PAYMENT_IN_FUTURE");
    const paidAt = new Date(Date.now() - 60_000).toISOString();
    const paid = await S.patchContractSubmission(db, admin, "seed_inq_1", { paymentCompletedAt: paidAt, reason: "입금 확인" });
    // 광고료 model: the payment date is information only — payable once ADMIN records the ad fee receipt
    expect(paid).toMatchObject({ payable: false, paymentCompletedAt: paidAt });
    expect((await db.inquiry.findUniqueOrThrow({ where: { id: "seed_inq_1" } })).paidAt?.toISOString()).toBe(paidAt);
    const AF = await import("@/server/settlement/ad-fee");
    expect(await code(AF.recordAdFeeReceipt(db, broker1, "seed_inq_1", { receivedOn: "2026-12-11", amount: 330_000, method: "TRANSFER" }))).toBe("FORBIDDEN");
    await AF.recordAdFeeReceipt(db, admin, "seed_inq_1", { receivedOn: "2026-12-11", amount: 330_000, method: "TRANSFER" }, "ip", new Date("2026-12-12T01:00:00Z"));
    expect((await S.getContractSubmission(db, broker1, "seed_inq_1")).submission).toMatchObject({ payable: true, adFeePayment: { status: "PAID", paid: 330_000, remaining: 0, paidInFullOn: "2026-12-11", receipts: [{ receivedOn: "2026-12-11", amount: 330_000 }] } });
    // DB freeze trigger: a confirmed submission keeps its contract link and status (CHECK constraints sit behind it)
    expect(await code(db.$executeRawUnsafe(`UPDATE contract_submissions SET contract_id = NULL WHERE inquiry_id = 'seed_inq_1'`))).toBe("IMMUTABLE_CONFIRMED");
    expect(await code(db.$executeRawUnsafe(`UPDATE contract_submissions SET status = 'REJECTED', reject_reason = NULL WHERE inquiry_id = 'seed_inq_1'`))).toBe("IMMUTABLE_CONFIRMED");
    const actions = (await db.auditLog.findMany({ where: { targetType: "contract_submission" }, orderBy: { at: "asc" } })).map((a) => a.action);
    expect(actions).toEqual(["contract.submission.create", "contract.submission.reject", "contract.submission.resubmit", "contract.submission.confirm", "contract.submission.payment", "contract.adFee.received"]);
  });
});
