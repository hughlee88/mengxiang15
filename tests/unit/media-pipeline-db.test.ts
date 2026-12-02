/**
 * W3 media pipeline — DB integration: upload → worker job → ready (video transcode + poster, photo downscale + thumb),
 * raw promotion (video with trim window, photo conversion), public visibility, retries → failed, advisory locks,
 * interrupted runs, thumbnail backfill, file cleanup.
 * Self-contained (creates its own office / users / listing) — needs only a migrated THROWAWAY database + ffmpeg:
 *   M15_TEST_DATABASE_URL=postgresql://…/m15_test_xxx npx vitest run tests/unit/media-pipeline-db.test.ts
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiError } from "@/server/errors";
import type { Actor } from "@/server/rbac/ownership";

const URL = process.env.M15_TEST_DATABASE_URL;
const FF = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
const d = URL && FF ? describe : describe.skip;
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
const exists = (f: string) => stat(f).then(() => true, () => false);
const sha = async (f: string) => createHash("sha256").update(await readFile(f)).digest("hex");

d("media pipeline — DB", () => {
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let storageDir = "";
  let genDir = "";
  let admin: Actor, broker: Actor;
  let listingId = "";
  let svc: {
    media: typeof import("@/server/media/service");
    pipe: typeof import("@/server/media/pipeline");
    raw: typeof import("@/server/raw/service");
    listings: typeof import("@/server/listings/service");
    jobs: typeof import("@/server/jobs");
  };
  const gen = (name: string, args: string[]) => {
    const out = path.join(genDir, name);
    execFileSync("ffmpeg", ["-v", "error", "-y", ...args, out], { stdio: ["ignore", "ignore", "pipe"] });
    return out;
  };
  const video = (name: string, size: string, sec: number, audio = false) =>
    gen(name, [
      "-f", "lavfi", "-i", `testsrc=size=${size}:rate=15:duration=${sec}`,
      ...(audio ? ["-f", "lavfi", "-i", `sine=duration=${sec}`, "-shortest", "-c:a", "aac"] : []),
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    ]);
  const form = async (file: string, category: string, extra: Record<string, string> = {}) => {
    const f = new FormData();
    f.set("file", new File([await readFile(file)], path.basename(file)));
    f.set("category", category);
    for (const [k, v] of Object.entries(extra)) f.set(k, v);
    return f;
  };
  const streamOf = (b: Uint8Array) => new ReadableStream<Uint8Array>({ start(c) { c.enqueue(b); c.close(); } });
  const publicMediaIds = async () => {
    const pub = await svc.listings.getPublicListing(listingId, "zh-CN");
    return pub.media.map((m) => m.id);
  };

  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(os.tmpdir(), "m15-media-storage-"));
    genDir = await mkdtemp(path.join(os.tmpdir(), "m15-media-gen-"));
    process.env.STORAGE_DIR = storageDir;
    db = (await import("@/server/db")).getDb();
    svc = {
      media: await import("@/server/media/service"),
      pipe: await import("@/server/media/pipeline"),
      raw: await import("@/server/raw/service"),
      listings: await import("@/server/listings/service"),
      jobs: await import("@/server/jobs"),
    };
    const tag = Date.now().toString(36);
    const office = await db.brokerOffice.create({ data: { name: `미디어 테스트 ${tag}`, addr: "제주시", tel: "064-000-0000", regNo: "T-1", brokerName: "김" } });
    const a = await db.user.create({ data: { email: `media_admin_${tag}@m15.local`, role: "ADMIN", name: "admin" } });
    const b = await db.user.create({ data: { email: `media_broker_${tag}@m15.local`, role: "BROKER", officeId: office.id, name: "broker" } });
    admin = { id: a.id, role: "ADMIN" };
    broker = { id: b.id, role: "BROKER", officeId: office.id };
    const listingNo = await (await import("@/server/listings/number")).nextListingNo(db, "rent");
    const l = await db.listing.create({ data: { listingNo, sec: "rent", ptype: "apt", area: "nohyeong", officeId: office.id, status: "approved", createdBy: b.id, approvedAt: new Date() } });
    listingId = l.id;
    await db.listingI18n.create({ data: { listingId, lang: "zh_CN", title: "测试房源", desc: "", tags: [], source: "human", reviewStatus: "published", reviewedBy: a.id, reviewedAt: new Date() } });
  }, 30_000);
  afterAll(async () => {
    await db?.$disconnect();
    for (const x of [storageDir, genDir]) if (x) await rm(x, { recursive: true, force: true });
  });

  it("video upload: hidden until processed; worker → 1280×720 H.264 + poster, original kept; then public with thumbUrl", async () => {
    const src = video("hd.mp4", "1920x1080", 3, true);
    const up = await svc.media.uploadListingMedia(broker, listingId, await form(src, "main"), "ip");
    const m0 = up.media;
    expect(m0).toMatchObject({ processStatus: "uploaded", kind: "video", width: 1920, height: 1080, thumbKey: null });
    expect(await code(svc.media.authorizeMediaRead(null, m0.id))).toBe("NOT_FOUND"); // not public before processing
    expect(await publicMediaIds()).not.toContain(m0.id);

    const r = await svc.pipe.runMediaJobs({ mediaId: m0.id });
    expect(r.videos).toMatchObject({ processed: 1, failed: 0, retry: 0 });
    const m = await db.media.findUniqueOrThrow({ where: { id: m0.id } });
    expect(m).toMatchObject({ processStatus: "ready", mime: "video/mp4", width: 1280, height: 720, durationSec: 3, flag: null });
    expect(m.storageKey).not.toBe(m0.storageKey);
    expect(m.storageKey).toMatch(new RegExp(`^listings/${listingId}/${m.id}-[0-9a-f]+\\.mp4$`));
    expect(m.sizeBytes).toBe((await stat(path.join(storageDir, m.storageKey))).size);
    expect(await exists(path.join(storageDir, m.thumbKey!))).toBe(true);
    expect(await exists(path.join(storageDir, m0.storageKey))).toBe(true); // original kept
    expect((await svc.media.authorizeMediaRead(null, m.id)).isPublic).toBe(true);
    const pub = (await svc.listings.getPublicListing(listingId, "zh-CN")).media.find((x) => x.id === m.id)!;
    expect(pub).toMatchObject({ kind: "video", thumbUrl: `/api/media/${m.id}?v=thumb`, width: 1280, height: 720 });
    const audit = await db.auditLog.findFirstOrThrow({ where: { targetType: "media", targetId: m.id, action: "media.process.done" } });
    expect(audit.after).toMatchObject({ originalKey: m0.storageKey, trim: null });
  }, 30_000);

  it("video > maxSeconds uploaded with allowTrim → needs_trim → trimmed to maxSeconds, flag cleared", async () => {
    const max = (await import("@/server/settings")).getSetting(db, "media.video.maxSeconds");
    expect(await max).toBe(40);
    const src = video("long.mp4", "320x240", 45);
    expect(await code(svc.media.uploadListingMedia(broker, listingId, await form(src, "extra"), "ip"))).toBe("VIDEO_TOO_LONG");
    const up = await svc.media.uploadListingMedia(broker, listingId, await form(src, "extra", { allowTrim: "1" }), "ip");
    expect(up.media).toMatchObject({ flag: "needs_trim", durationSec: 45 });
    await svc.pipe.runMediaJobs({ mediaId: up.media.id });
    const m = await db.media.findUniqueOrThrow({ where: { id: up.media.id } });
    expect(m).toMatchObject({ processStatus: "ready", flag: null, width: 320, height: 240 });
    expect(m.durationSec).toBeLessThanOrEqual(40);
    expect(await publicMediaIds()).toContain(m.id);
  }, 30_000);

  it("photo upload 3000×2000 → stored 1280 px + 480 px thumb immediately; delete removes served, thumb and original", async () => {
    const src = gen("big.jpg", ["-f", "lavfi", "-i", "testsrc=size=3000x2000", "-frames:v", "1"]);
    const up = await svc.media.uploadListingMedia(broker, listingId, await form(src, "room"), "ip");
    const m = up.media;
    expect(m).toMatchObject({ processStatus: "ready", width: 1280, height: 853, mime: "image/jpeg" });
    expect(m.thumbKey).toBeTruthy();
    expect(m.storageKey).not.toBe(`listings/${listingId}/${m.id}.jpg`);
    const original = path.join(storageDir, `listings/${listingId}/${m.id}.jpg`);
    expect(await exists(original)).toBe(true);
    const pub = (await svc.listings.getPublicListing(listingId, "zh-CN")).media.find((x) => x.id === m.id)!;
    expect(pub.thumbUrl).toBe(`/api/media/${m.id}?v=thumb`);
    await svc.media.deleteListingMedia(broker, listingId, m.id, "ip");
    for (const k of [m.storageKey, m.thumbKey!]) expect(await exists(path.join(storageDir, k))).toBe(false);
    expect(await exists(original)).toBe(false);
  }, 20_000);

  it("raw video promotion: queued (uploaded, points at raw file) → worker trims a 45 s clip from trimStart; raw untouched", async () => {
    const src = video("raw45.mp4", "320x240", 45);
    const bytes = new Uint8Array(await readFile(src));
    const asset = (await svc.raw.uploadRawAsset(broker, listingId, { body: streamOf(bytes), name: "현장.mp4", contentLength: bytes.length, contentType: "video/mp4" }, "ip")).asset;
    expect(await code(svc.raw.promoteRawAsset(broker, asset.id, { category: "extra" }, "ip"))).toBe("FORBIDDEN");
    expect(await code(svc.raw.promoteRawAsset(admin, asset.id, { category: "room" }, "ip"))).toBe("WRONG_MEDIA_KIND");
    expect(await code(svc.raw.promoteRawAsset(admin, asset.id, { category: "extra", trimStart: -1 }, "ip"))).toBe("VALIDATION");
    const p = await svc.raw.promoteRawAsset(admin, asset.id, { category: "extra", trimStart: 3 }, "ip");
    expect(p.processStatus).toBe("uploaded");
    const rawRow = await db.rawAsset.findUniqueOrThrow({ where: { id: asset.id } });
    const m0 = await db.media.findUniqueOrThrow({ where: { id: p.mediaId } });
    expect(m0).toMatchObject({ kind: "video", category: "extra", processStatus: "uploaded", storageKey: rawRow.storageKey });
    const rawFile = path.join(storageDir, rawRow.storageKey);
    const before = await sha(rawFile);
    await svc.pipe.runMediaJobs({ mediaId: p.mediaId });
    const m = await db.media.findUniqueOrThrow({ where: { id: p.mediaId } });
    expect(m.processStatus).toBe("ready");
    expect(m.durationSec).toBeLessThanOrEqual(40);
    expect(m.storageKey.startsWith(`listings/${listingId}/`)).toBe(true);
    const done = await db.auditLog.findFirstOrThrow({ where: { targetType: "media", targetId: m.id, action: "media.process.done" } });
    expect(done.after).toMatchObject({ trim: { startSec: 3, durationSec: 40 } });
    expect(await sha(rawFile)).toBe(before);
    // deleting the media never deletes the raw original
    await svc.media.deleteListingMedia(admin, listingId, m.id, "ip");
    expect(await exists(rawFile)).toBe(true);
  }, 30_000);

  it("raw photo promotion: large JPEG converted now; undecodable HEIC → 422 PHOTO_CONVERT_FAILED, raw stays uploaded", async () => {
    const big = new Uint8Array(await readFile(gen("raw-big.jpg", ["-f", "lavfi", "-i", "testsrc=size=4000x3000", "-frames:v", "1"])));
    const a = (await svc.raw.uploadRawAsset(broker, listingId, { body: streamOf(big), name: "방.jpg", contentLength: big.length, contentType: "image/jpeg" }, "ip")).asset;
    const p = await svc.raw.promoteRawAsset(admin, a.id, { category: "living" }, "ip");
    expect(p.processStatus).toBe("ready");
    const m = await db.media.findUniqueOrThrow({ where: { id: p.mediaId } });
    expect(m).toMatchObject({ width: 1280, height: 960, processStatus: "ready" });
    expect(m.thumbKey).toBeTruthy();
    // fake HEIC (valid ftyp brand, no image) — ffmpeg 6.1 / bookworm cannot decode HEIF and there is no heif-convert here
    const heic = new Uint8Array(4000).fill(0x41);
    heic.set([0, 0, 0, 0x18, ...[..."ftypheic"].map((c) => c.charCodeAt(0))]);
    const h = (await svc.raw.uploadRawAsset(broker, listingId, { body: streamOf(heic), name: "IMG_0001.HEIC", contentLength: heic.length, contentType: "image/heic" }, "ip")).asset;
    expect(h.mime).toBe("image/heic");
    expect(await code(svc.raw.promoteRawAsset(admin, h.id, { category: "living" }, "ip"))).toBe("PHOTO_CONVERT_FAILED");
    expect((await db.rawAsset.findUniqueOrThrow({ where: { id: h.id } })).status).toBe("uploaded");
  }, 20_000);

  it("unreadable video: retried MAX_ATTEMPTS times, then failed + flag failed:<CODE>, never picked again", async () => {
    const { MEDIA_PROCESS } = await import("@/server/config");
    const id = "mtestbad" + Date.now().toString(36);
    const key = `listings/${listingId}/${id}.mp4`;
    const { getStorage } = await import("@/server/storage");
    await getStorage().put(key, new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, ...new Array(800).fill(0x41)]), "video/mp4");
    await db.media.create({ data: { id, listingId, ownerType: "LISTING", ownerId: listingId, category: "extra", kind: "video", storageKey: key, mime: "video/mp4", sizeBytes: 812, uploadedBy: broker.id } });
    for (let i = 1; i < MEDIA_PROCESS.MAX_ATTEMPTS; i++) {
      const r = await svc.pipe.runMediaJobs({ mediaId: id });
      expect(r.videos.retry).toBe(1);
      expect((await db.media.findUniqueOrThrow({ where: { id } })).processStatus).toBe("uploaded");
    }
    const r = await svc.pipe.runMediaJobs({ mediaId: id });
    expect(r.videos.failed).toBe(1);
    expect(r.errors[0]).toContain("PROBE_FAILED");
    expect(await db.media.findUniqueOrThrow({ where: { id } })).toMatchObject({ processStatus: "failed", flag: "failed:PROBE_FAILED" });
    expect(await db.auditLog.count({ where: { targetType: "media", targetId: id, action: "media.process.error" } })).toBe(MEDIA_PROCESS.MAX_ATTEMPTS);
    expect((await svc.pipe.runMediaJobs({ mediaId: id })).videos).toMatchObject({ processed: 0, failed: 0, retry: 0, skipped: 0 });
    await db.media.delete({ where: { id } });
  }, 20_000);

  it("over-long video without trim consent → failed immediately (VIDEO_TOO_LONG, permanent)", async () => {
    const src = video("long2.mp4", "320x240", 45);
    const id = "mtestlong" + Date.now().toString(36);
    const key = `listings/${listingId}/${id}.mp4`;
    const { getStorage } = await import("@/server/storage");
    await getStorage().put(key, new Uint8Array(await readFile(src)), "video/mp4");
    await db.media.create({ data: { id, listingId, ownerType: "LISTING", ownerId: listingId, category: "extra", kind: "video", storageKey: key, mime: "video/mp4", sizeBytes: 1, uploadedBy: broker.id } });
    const r = await svc.pipe.runMediaJobs({ mediaId: id });
    expect(r.videos.failed).toBe(1);
    expect(await db.media.findUniqueOrThrow({ where: { id } })).toMatchObject({ processStatus: "failed", flag: "failed:VIDEO_TOO_LONG" });
    await db.media.delete({ where: { id } });
  }, 20_000);

  it("advisory lock: a row locked by another worker is skipped; a stale `processing` row is recovered (counted INTERRUPTED)", async () => {
    const src = video("lock.mp4", "640x360", 2);
    const id = "mtestlock" + Date.now().toString(36);
    const key = `listings/${listingId}/${id}.mp4`;
    const { getStorage } = await import("@/server/storage");
    await getStorage().put(key, new Uint8Array(await readFile(src)), "video/mp4");
    await db.media.create({ data: { id, listingId, ownerType: "LISTING", ownerId: listingId, category: "extra", kind: "video", storageKey: key, mime: "video/mp4", sizeBytes: 1, uploadedBy: broker.id, processStatus: "processing" } });
    const other = new Client({ connectionString: URL });
    await other.connect();
    try {
      await other.query("SELECT pg_advisory_lock($1, hashtext($2))", [0x6d15, id]);
      expect((await svc.pipe.runMediaJobs({ mediaId: id })).videos).toMatchObject({ processed: 0, skipped: 1 });
      expect((await db.media.findUniqueOrThrow({ where: { id } })).processStatus).toBe("processing");
      await other.query("SELECT pg_advisory_unlock($1, hashtext($2))", [0x6d15, id]);
    } finally {
      await other.end();
    }
    // lock free + still `processing` → the previous worker died: recorded as an attempt, then processed
    const r = await svc.jobs.runJobsOnce(db);
    expect(r.media).toBeTruthy();
    const m = await db.media.findUniqueOrThrow({ where: { id } });
    expect(m).toMatchObject({ processStatus: "ready", width: 640, height: 360 });
    const err = await db.auditLog.findFirstOrThrow({ where: { targetType: "media", targetId: id, action: "media.process.error" } });
    expect(JSON.stringify(err.after)).toContain("INTERRUPTED");
  }, 30_000);

  it("thumbnail / poster backfill for ready rows without thumbKey (seeded media)", async () => {
    const { getStorage } = await import("@/server/storage");
    const ph = "mtestseedp" + Date.now().toString(36);
    const vd = "mtestseedv" + Date.now().toString(36);
    const pk = `listings/${listingId}/${ph}.jpg`;
    const vk = `listings/${listingId}/${vd}.mp4`;
    await getStorage().put(pk, new Uint8Array(await readFile(gen("seed.jpg", ["-f", "lavfi", "-i", "testsrc=size=1280x720", "-frames:v", "1"]))), "image/jpeg");
    await getStorage().put(vk, new Uint8Array(await readFile(video("seed.mp4", "640x360", 2))), "video/mp4");
    const common = { listingId, ownerType: "LISTING" as const, ownerId: listingId, uploadedBy: broker.id, processStatus: "ready" as const, sizeBytes: 1 };
    await db.media.create({ data: { ...common, id: ph, category: "kitchen", kind: "photo", storageKey: pk, mime: "image/jpeg" } });
    await db.media.create({ data: { ...common, id: vd, category: "extra", kind: "video", storageKey: vk, mime: "video/mp4" } });
    await svc.pipe.runMediaJobs({ mediaId: ph });
    await svc.pipe.runMediaJobs({ mediaId: vd });
    const p = await db.media.findUniqueOrThrow({ where: { id: ph } });
    const v = await db.media.findUniqueOrThrow({ where: { id: vd } });
    // backfilled photos are re-encoded too (no EXIF/GPS in the served copy); the original object stays untouched
    expect(p).toMatchObject({ processStatus: "ready", width: 1280, height: 720, mime: "image/jpeg" });
    expect(p.storageKey).not.toBe(pk);
    expect(p.storageKey.startsWith(`listings/${listingId}/${ph}-`)).toBe(true);
    expect(p.thumbKey).toBeTruthy();
    expect(v).toMatchObject({ processStatus: "ready", storageKey: vk });
    expect(v.thumbKey).toMatch(/\.jpg$/);
  }, 20_000);
});
