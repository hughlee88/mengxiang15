/**
 * 我要卖 photos + agency names (2026-12-02 owner decisions) — DB integration:
 *  - upload: visitor cookie required, type by magic bytes, size from the setting, stored re-encoded under private/sell/
 *    without metadata, pending cap
 *  - token binding: another visitor / no visitor / reused / expired / duplicate token → PHOTO_TOKEN_INVALID; tokens
 *    only for SELL_REQUEST; count ≤ setting sellRequest.maxPhotos (changing the setting changes the limit)
 *  - privacy: ADMIN detail lists the photos, other roles get null, download ADMIN-only + PII-logged, wrong inquiry 404,
 *    the customer response carries nothing
 *  - delete by the uploader only (unlinked only); worker cleanup after 24 h (linked kept)
 *  - agency nameZh via the admin API (legacy nameEn accepted, never shown) and localized on public tour / travel-product pages
 * Runs against a THROWAWAY database after `prisma migrate deploy` + `prisma db seed`. Needs ffmpeg. Skipped unless
 * M15_TEST_DATABASE_URL:  M15_TEST_DATABASE_URL=postgresql://…/m15_test_x npx vitest run tests/unit/sell-photos-db.test.ts
 */
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiError } from "@/server/errors";
import type { Actor } from "@/server/rbac/ownership";
import { exifOrientationSegment, jpegMetadataMarkers } from "@/server/media/exif";

const URL = process.env.M15_TEST_DATABASE_URL;
const hasFf = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    execFileSync("ffprobe", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
const d = URL && hasFf ? describe : describe.skip;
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
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

d("我要卖 photos + agency names — DB", () => {
  let storageDir = "";
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let admin: Actor, interp1: Actor, broker1: Actor, seller1: Actor;
  let sp: typeof import("@/server/inquiries/sell-photos");
  let inq: typeof import("@/server/inquiries/service");
  let agencies: typeof import("@/server/agencies");
  let pub: typeof import("@/server/content/public");
  let jobs: typeof import("@/server/jobs");
  let jpeg: Uint8Array;

  const upload = (visitorId: string | null, bytes: Uint8Array = jpeg, now?: Date) => sp.uploadSellPhoto({ bytes, visitorId, ip: "203.0.113.7", now });
  const sell = (visitorId: string | null, photoTokens?: string[], wechat = `wx_sp${++vseq}`) =>
    inq.submitInquiry({ kind: "SELL_REQUEST", wechatId: wechat, consent: true, sell: { cat: "living", cond: "NEW", title: "电饭煲", price: 20000 }, photoTokens }, { visitorId, userId: null, ip: "203.0.113.7" });

  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(os.tmpdir(), "m15-sellph-storage-"));
    process.env.STORAGE_DIR = storageDir;
    db = (await import("@/server/db")).getDb();
    sp = await import("@/server/inquiries/sell-photos");
    inq = await import("@/server/inquiries/service");
    agencies = await import("@/server/agencies");
    pub = await import("@/server/content/public");
    jobs = await import("@/server/jobs");
    const u = async (email: string) => {
      const x = await db.user.findUniqueOrThrow({ where: { email } });
      return { id: x.id, role: x.role, officeId: x.officeId, storeId: x.storeId, agencyId: x.agencyId, partnerId: x.partnerId } as Actor;
    };
    admin = await u("admin@m15.local");
    interp1 = await u("interp1@m15.local");
    broker1 = await u("broker1@m15.local");
    seller1 = await u("seller1@m15.local");
    // test photo: 640×480 JPEG + EXIF orientation + a GPS-like APP1 + a comment (all must be gone after processing)
    const src = path.join(storageDir, "src.jpg");
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=640x480", "-frames:v", "1", src], { stdio: "ignore" });
    const raw = new Uint8Array(await readFile(src));
    const gps = [...ascii("Exif\0\0MM"), 0, 42, 0, 0, 0, 8, ...ascii("GPSLatitude=33.4996N")];
    const app1 = new Uint8Array([0xff, 0xe1, (gps.length + 2) >> 8, (gps.length + 2) & 0xff, ...gps]);
    const com = ascii("owner-phone-010");
    jpeg = new Uint8Array([...raw.subarray(0, 2), ...exifOrientationSegment(6), ...app1, 0xff, 0xfe, 0, com.length + 2, ...com, ...raw.subarray(2)]);
  });
  afterAll(async () => {
    await rm(storageDir, { recursive: true, force: true });
  });

  it("upload: visitor required, type / size checks, private re-encoded JPEG without metadata", async () => {
    expect(await code(upload(null))).toBe("VISITOR_REQUIRED");
    expect(await code(upload("not-a-visitor"))).toBe("VISITOR_REQUIRED");
    const v = vid();
    expect(await code(upload(v, new Uint8Array(0)))).toBe("EMPTY_FILE");
    expect(await code(upload(v, new Uint8Array([...ascii("%PDF-1.7"), ...new Array(100).fill(0)])))).toBe("UNSUPPORTED_TYPE");
    expect(await code(upload(v, new Uint8Array([...ascii("<svg xmlns='http://www.w3.org/2000/svg'>"), ...new Array(100).fill(32)])))).toBe("UNSUPPORTED_TYPE");
    // JPEG magic but garbage body → cannot be decoded
    expect(await code(upload(v, new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(500).fill(7)])))).toBe("PHOTO_UNREADABLE");
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    big.set([0xff, 0xd8, 0xff, 0xe0]);
    expect(await code(upload(v, big))).toBe("FILE_TOO_LARGE");

    const r = await upload(v);
    expect(r.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r).toMatchObject({ width: 480, height: 640, maxPhotos: 3 }); // EXIF orientation 6 applied
    const row = await db.sellRequestPhoto.findUniqueOrThrow({ where: { tokenHash: sp.hashSellToken(r.token) } });
    expect(row).toMatchObject({ visitorId: v, inquiryId: null, mime: "image/jpeg", sourceMime: "image/jpeg" });
    expect(row.storageKey.startsWith("private/sell/")).toBe(true);
    expect(row.thumbKey.startsWith("private/sell/")).toBe(true);
    expect(JSON.stringify(row)).not.toContain(r.token); // only the hash is stored
    for (const key of [row.storageKey, row.thumbKey]) {
      const b = new Uint8Array(await readFile(path.join(storageDir, key)));
      expect(jpegMetadataMarkers(b)).toEqual([]);
      expect(Buffer.from(b).includes(Buffer.from("GPSLatitude"))).toBe(false);
      expect(Buffer.from(b).includes(Buffer.from("owner-phone"))).toBe(false);
    }
    // no other file than the processed JPEG + thumbnail is kept for this upload
    const { readdir } = await import("node:fs/promises");
    expect((await readdir(path.join(storageDir, "private/sell"))).filter((f) => f.startsWith(row.id)).sort()).toEqual([`${row.id}.jpg`, `${row.id}_t.jpg`]);
  });

  it("token binding: other visitor / no visitor / expired / reused / duplicate tokens are refused", async () => {
    const a = vid();
    const b = vid();
    const t1 = (await upload(a)).token;
    const t2 = (await upload(a)).token;
    expect(await code(sell(b, [t1]))).toBe("PHOTO_TOKEN_INVALID"); // another browser
    expect(await code(sell(null, [t1]))).toBe("PHOTO_TOKEN_INVALID"); // no cookie
    expect(await code(sell(a, ["x".repeat(43)]))).toBe("PHOTO_TOKEN_INVALID"); // unknown
    expect(await code(sell(a, [t1, t1]))).toBe("PHOTO_TOKEN_DUPLICATE");
    // a failed submission creates nothing and keeps the tokens usable
    expect(await db.sellRequestPhoto.count({ where: { tokenHash: { in: [t1, t2].map(sp.hashSellToken) }, inquiryId: { not: null } } })).toBe(0);
    const ok = await sell(a, [t2, t1]);
    expect(ok.duplicate).toBe(false);
    expect(JSON.stringify(ok)).not.toContain("private/sell");
    expect(Object.keys(ok.inquiry)).not.toContain("sellPhotos");
    const linked = await db.sellRequestPhoto.findMany({ where: { inquiryId: ok.inquiry.id }, orderBy: { sort: "asc" } });
    expect(linked.map((x) => x.tokenHash)).toEqual([t2, t1].map(sp.hashSellToken));
    expect(linked.every((x) => x.linkedAt !== null)).toBe(true);
    // reuse for another inquiry (same visitor) → refused
    expect(await code(sell(a, [t1]))).toBe("PHOTO_TOKEN_INVALID");
    // expired token (uploaded 3 h ago, TTL 2 h)
    const old = (await upload(a, jpeg, new Date(Date.now() - 3 * 3_600_000))).token;
    expect(await code(sell(a, [old]))).toBe("PHOTO_TOKEN_INVALID");
    // the DB refuses moving a linked photo to another inquiry
    const other = await sell(a);
    const moved = await db.sellRequestPhoto.update({ where: { id: linked[0]!.id }, data: { inquiryId: other.inquiry.id } }).then(() => null, (e: Error) => e.message);
    expect(moved).toMatch(/linked photo cannot be moved/);
    expect((await db.sellRequestPhoto.findUniqueOrThrow({ where: { id: linked[0]!.id } })).inquiryId).toBe(ok.inquiry.id);
  });

  it("max count follows the setting; tokens only for SELL_REQUEST", async () => {
    const v = vid();
    const toks = [];
    for (let i = 0; i < 4; i++) toks.push((await upload(v)).token);
    expect(await code(sell(v, toks))).toBe("TOO_MANY_PHOTOS");
    expect(
      await code(inq.submitInquiry({ kind: "ASK", wechatId: "wx_ask_ph", consent: true, message: "你好", photoTokens: [toks[0]!] }, { visitorId: v, userId: null, ip: null })),
    ).toBe("PHOTOS_NOT_ALLOWED");
    // setting lowered to 1 → two photos refused, one accepted
    const s = await db.setting.create({ data: { key: "sellRequest.maxPhotos", value: 1, effectiveFrom: new Date(Date.now() - 1000), changedBy: admin.id, reason: "test" } });
    try {
      expect(await code(sell(v, toks.slice(0, 2)))).toBe("TOO_MANY_PHOTOS");
      const one = await sell(v, toks.slice(0, 1));
      expect(await db.sellRequestPhoto.count({ where: { inquiryId: one.inquiry.id } })).toBe(1);
      // 0 = uploads disabled
      await db.setting.create({ data: { key: "sellRequest.maxPhotos", value: 0, effectiveFrom: new Date(Date.now() - 500), changedBy: admin.id, reason: "test" } });
      expect(await code(upload(v))).toBe("SELL_PHOTOS_DISABLED");
    } finally {
      await db.setting.deleteMany({ where: { key: "sellRequest.maxPhotos", reason: "test" } });
      void s;
    }
    expect((await sp.sellPhotoLimits(db)).maxPhotos).toBe(3);
    // form config exposes the limits
    const cfg = await inq.getStoreCandidates({ visitorId: v, userId: null }, db);
    expect(cfg.sellPhotos).toEqual({ maxPhotos: 3, maxBytes: 10 * 1024 * 1024 });
    // a visitor cannot hoard unlimited pending uploads
    const w = vid();
    const { SELL_PHOTO } = await import("@/server/config");
    await db.sellRequestPhoto.createMany({
      data: Array.from({ length: SELL_PHOTO.MAX_PENDING_PER_VISITOR }, (_, i) => ({
        id: `sp_fake_${w}_${i}`, tokenHash: `fake_${w}_${i}`, visitorId: w, storageKey: `private/sell/fake_${i}.jpg`, thumbKey: `private/sell/fake_${i}_t.jpg`,
        mime: "image/jpeg", sourceMime: "image/jpeg", sizeBytes: 1, width: 1, height: 1, expiresAt: new Date(Date.now() + 3_600_000),
      })),
    });
    expect(await code(upload(w))).toBe("TOO_MANY_PENDING");
    await db.sellRequestPhoto.deleteMany({ where: { visitorId: w } });
  });

  it("privacy: ADMIN-only listing and PII-logged download; interpreter / broker / supplier never", async () => {
    const v = vid();
    const toks = [(await upload(v)).token, (await upload(v)).token, (await upload(v)).token];
    const r = await sell(v, toks);
    const id = r.inquiry.id;
    const det = await inq.getInquiry(admin, id, "ip");
    expect(det.sellPhotos).toHaveLength(3);
    for (const p of det.sellPhotos!) {
      expect(p.url).toBe(`/api/inquiries/${id}/sell-photos/${p.id}`);
      expect(p.thumbUrl).toBe(`${p.url}?size=thumb`);
      expect(JSON.stringify(p)).not.toContain("private/");
    }
    // assigned interpreter sees the inquiry but not the photos, and cannot download them
    await inq.assignInterpreter(admin, id, { interpreterId: interp1.id }, "ip");
    const idet = await inq.getInquiry(interp1, id, "ip");
    expect(idet.sellPhotos).toBeNull();
    const photoId = det.sellPhotos![0]!.id;
    expect(await code(sp.authorizeSellPhotoDownload(interp1, id, photoId, "full", "ip"))).toBe("FORBIDDEN");
    expect(await code(sp.authorizeSellPhotoDownload(broker1, id, photoId, "full", "ip"))).toBe("FORBIDDEN");
    expect(await code(sp.authorizeSellPhotoDownload(seller1, id, photoId, "thumb", "ip"))).toBe("FORBIDDEN");
    expect(await code(inq.getInquiry(broker1, id, "ip"))).toBe("NOT_FOUND"); // not their office
    // ADMIN: photo of another inquiry → 404; correct → key + PII log
    const other = await sell(v);
    expect(await code(sp.authorizeSellPhotoDownload(admin, other.inquiry.id, photoId, "full", "ip"))).toBe("NOT_FOUND");
    const before = await db.piiAccessLog.count({ where: { targetId: id, purpose: `inquiry.sell_photo:${photoId}` } });
    const dl = await sp.authorizeSellPhotoDownload(admin, id, photoId, "full", "198.51.100.1");
    expect(dl.key.startsWith("private/sell/")).toBe(true);
    const th = await sp.authorizeSellPhotoDownload(admin, id, photoId, "thumb", "198.51.100.1");
    expect(th.key).toMatch(/_t\.jpg$/);
    const logs = await db.piiAccessLog.findMany({ where: { targetId: id, purpose: `inquiry.sell_photo:${photoId}` } });
    expect(logs.length).toBe(before + 2);
    expect(logs.map((l) => l.fields[0]).sort()).toEqual(["sellPhoto", "sellPhoto.thumb"]);
    expect(logs.every((l) => l.actorId === admin.id)).toBe(true);
    // never a public media row (public /api/media/:id serves the media table only)
    expect(await db.media.count({ where: { storageKey: { startsWith: "private/" } } })).toBe(0);
  });

  it("delete by uploader only (unlinked only); worker cleanup after 24 h keeps linked photos", async () => {
    const a = vid();
    const t = (await upload(a)).token;
    const row = await db.sellRequestPhoto.findUniqueOrThrow({ where: { tokenHash: sp.hashSellToken(t) } });
    expect(await sp.deleteSellPhoto(t, vid())).toEqual({ deleted: false });
    expect(await sp.deleteSellPhoto(t, null)).toEqual({ deleted: false });
    expect(await sp.deleteSellPhoto(t, a)).toEqual({ deleted: true });
    expect(await db.sellRequestPhoto.findUnique({ where: { id: row.id } })).toBeNull();
    expect(await stat(path.join(storageDir, row.storageKey)).catch(() => null)).toBeNull();
    // linked → not deletable by the customer
    const t2 = (await upload(a)).token;
    const linkedInq = await sell(a, [t2]);
    expect(await sp.deleteSellPhoto(t2, a)).toEqual({ deleted: false });

    // cleanup: abandoned 25 h ago → deleted (row + files); recent unlinked and linked → kept
    const stale = await upload(a, jpeg, new Date(Date.now() - 25 * 3_600_000));
    const staleRow = await db.sellRequestPhoto.findUniqueOrThrow({ where: { tokenHash: sp.hashSellToken(stale.token) } });
    const fresh = await upload(a);
    const tick = await jobs.runJobsOnce(db);
    expect((tick.sellPhotos as { deleted: number }).deleted).toBeGreaterThanOrEqual(1);
    expect(await db.sellRequestPhoto.findUnique({ where: { id: staleRow.id } })).toBeNull();
    expect(await stat(path.join(storageDir, staleRow.storageKey)).catch(() => null)).toBeNull();
    expect(await stat(path.join(storageDir, staleRow.thumbKey)).catch(() => null)).toBeNull();
    expect(await db.sellRequestPhoto.count({ where: { tokenHash: sp.hashSellToken(fresh.token) } })).toBe(1);
    const kept = await db.sellRequestPhoto.findFirstOrThrow({ where: { inquiryId: linkedInq.inquiry.id } });
    expect(await stat(path.join(storageDir, kept.storageKey))).toBeTruthy();
  });

  it("agency nameZh: admin API accepts / returns it (legacy nameEn accepted but not returned); public tour & travel product localized", async () => {
    const created = await agencies.createAgency(admin, { name: "한라 여행사", nameZh: "汉拿旅行社", nameEn: "Halla Tours" }, "ip");
    expect(created).toMatchObject({ name: "한라 여행사", nameZh: "汉拿旅行社" });
    expect(created).not.toHaveProperty("nameEn");
    expect((await agencies.listAgencies(admin)).items.find((x) => x.id === created.id)).toMatchObject({ nameZh: "汉拿旅行社" });
    const upd = await agencies.updateAgency(admin, created.id, { nameEn: "" }, "ip");
    expect(upd).not.toHaveProperty("nameEn");
    expect(await code(agencies.createAgency(admin, { name: "x", nameZh: "y".repeat(81) }, "ip"))).toMatch(/^ZodError:/);
    expect(await code(agencies.updateAgency(interp1, created.id, { nameZh: "z" }, "ip"))).toBe("FORBIDDEN");

    // seed agency: 드림 여행사 (예시) / 梦想旅行社（示例）; a legacy English name is never shown (lang=en → zh-CN)
    await db.agency.update({ where: { id: "seed_agency_1" }, data: { nameEn: "Dream Travel (sample)" } });
    const name = async (lang: string) => ((await pub.getPublicContent("TOUR", "seed_tour_1", lang)) as { agency: { name: string } | null }).agency?.name;
    expect(await name("zh-CN")).toBe("梦想旅行社（示例）");
    expect(await name("en")).toBe("梦想旅行社（示例）");
    expect(await name("ko")).toBe("드림 여행사 (예시)");
    const tp = (await pub.getPublicContent("TRAVEL_PRODUCT", "seed_travel_1", "en")) as { agency: { name: string } | null };
    expect(tp.agency?.name).toBe("梦想旅行社（示例）");
    const list = await pub.listPublicContent("TRAVEL_PRODUCT", new URLSearchParams({ lang: "zh-CN" }));
    expect((list.items as { agency: { name: string } | null }[]).filter((x) => x.agency).every((x) => x.agency!.name === "梦想旅行社（示例）")).toBe(true);
    // no nameZh → Korean
    await db.agency.update({ where: { id: "seed_agency_1" }, data: { nameZh: "" } });
    expect(await name("zh-CN")).toBe("드림 여행사 (예시)");
    expect(await name("en")).toBe("드림 여행사 (예시)");
  });
});
