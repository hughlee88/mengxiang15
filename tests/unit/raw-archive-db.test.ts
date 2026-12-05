/**
 * 원본 보관 (raw originals → operator PC ZIP → confirmed purge) + DB 백업 — DB integration against a THROWAWAY database
 * (migrated + seeded) with a temp storage dir. pg_dump tests run when the binary is on PATH.
 *   M15_TEST_DATABASE_URL=postgresql://…/m15_test_xxx npx vitest run tests/unit/raw-archive-db.test.ts
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as yauzl from "yauzl";
import { ApiError } from "@/server/errors";
import type { Actor } from "@/server/rbac/ownership";

const URL = process.env.M15_TEST_DATABASE_URL;
const d = URL ? describe : describe.skip;
if (URL) process.env.DATABASE_URL = URL;
const HAS_PG_DUMP = (() => {
  try {
    execFileSync("pg_dump", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

async function err(p: Promise<unknown>): Promise<{ code: string; status: number } | null> {
  try {
    await p;
    return null;
  } catch (e) {
    if (e instanceof ApiError) return { code: e.code, status: e.status };
    throw e;
  }
}
const code = async (p: Promise<unknown>) => (await err(p))?.code ?? null;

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
function fileBytes(head: number[] | string, size: number, fill: number) {
  const b = new Uint8Array(size);
  for (let i = 0; i < size; i++) b[i] = (fill + i * 31) & 0xff;
  b.set(typeof head === "string" ? [...head].map((c) => c.charCodeAt(0)) : head);
  return b;
}
const JPEG = (size: number, fill: number) => fileBytes([0xff, 0xd8, 0xff, 0xe0], size, fill);
const PDF = (size: number, fill: number) => fileBytes("%PDF-1.7\n", size, fill);
const MP4 = (size: number, fill: number) => fileBytes([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d], size, fill);
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

async function readAll(s: ReadableStream<Uint8Array>): Promise<Buffer> {
  const parts: Buffer[] = [];
  const r = s.getReader();
  for (;;) {
    const x = await r.read();
    if (x.done) break;
    parts.push(Buffer.from(x.value));
  }
  return Buffer.concat(parts);
}

/** unzip (yauzl) → { path → bytes } */
function unzip(buf: Buffer): Promise<Map<string, Buffer>> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buf, { lazyEntries: true, validateEntrySizes: true }, (e, zf) => {
      if (e || !zf) return reject(e);
      const out = new Map<string, Buffer>();
      zf.on("entry", (entry: yauzl.Entry) => {
        zf.openReadStream(entry, (e2, rs) => {
          if (e2 || !rs) return reject(e2);
          const parts: Buffer[] = [];
          rs.on("data", (c: Buffer) => parts.push(c));
          rs.on("end", () => {
            out.set(entry.fileName, Buffer.concat(parts));
            zf.readEntry();
          });
          rs.on("error", reject);
        });
      });
      zf.on("end", () => resolve(out));
      zf.on("error", reject);
      zf.readEntry();
    });
  });
}

const DAY = 86_400_000;

d("원본 보관 — DB", () => {
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let storageDir = "";
  let admin: Actor, broker: Actor;
  let listingA = "", listingB = "", listingNoA = "";
  let svc: {
    raw: typeof import("@/server/raw/service");
    archive: typeof import("@/server/raw/archive");
    backup: typeof import("@/server/ops/db-backup");
    settings: typeof import("@/server/settings");
  };
  const ids: Record<string, string> = {};
  const bytes: Record<string, Uint8Array> = {};
  const old = new Date(Date.now() - 40 * DAY);
  const exists = (key: string) => stat(path.join(storageDir, key)).then(() => true, () => false);

  async function up(name: string, listingId: string, b: Uint8Array, opts: { purpose?: "listing" | "contract"; kindHint?: "document" } = {}) {
    const r = await svc.raw.uploadRawAsset(admin, listingId, { body: streamOf(b), name, contentLength: b.length, contentType: null, purpose: opts.purpose, kindHint: opts.kindHint ?? null }, "ip");
    ids[name] = r.asset.id;
    bytes[name] = b;
    return r;
  }
  /** simulates "promote": a media row serving its own (processed) file or still pointing at the raw key */
  async function promote(name: string, opts: { ready: boolean; pointAtRaw?: boolean; category?: "main" | "living" | "room" }) {
    const a = await db.rawAsset.findUniqueOrThrow({ where: { id: ids[name] } });
    const mediaId = "m" + a.id.slice(-12);
    const key = opts.pointAtRaw ? a.storageKey : `listings/${a.listingId}/${mediaId}.${a.kind === "video" ? "mp4" : "jpg"}`;
    if (!opts.pointAtRaw) {
      await rm(path.join(storageDir, key), { force: true });
      const { mkdir } = await import("node:fs/promises");
      await mkdir(path.dirname(path.join(storageDir, key)), { recursive: true });
      await writeFile(path.join(storageDir, key), Buffer.from("processed"));
    }
    await db.media.create({
      data: {
        id: mediaId, listingId: a.listingId, ownerType: "LISTING", ownerId: a.listingId, category: opts.category ?? "main", kind: a.kind === "video" ? "video" : "photo",
        storageKey: key, mime: a.kind === "video" ? "video/mp4" : "image/jpeg", sizeBytes: 9, processStatus: opts.ready ? "ready" : "uploaded", uploadedBy: admin.id,
      },
    });
    await db.rawAsset.update({ where: { id: a.id }, data: { status: "in_use", promotedMediaId: mediaId } });
    return { mediaId, key };
  }

  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(os.tmpdir(), "m15-archive-storage-"));
    process.env.STORAGE_DIR = storageDir;
    db = (await import("@/server/db")).getDb();
    svc = {
      raw: await import("@/server/raw/service"),
      archive: await import("@/server/raw/archive"),
      backup: await import("@/server/ops/db-backup"),
      settings: await import("@/server/settings"),
    };
    const tag = Date.now().toString(36);
    const office = await db.brokerOffice.create({ data: { name: `보관 테스트 ${tag}`, addr: "제주시", tel: "064-000-0000", regNo: "T-1", brokerName: "김" } });
    const a = await db.user.create({ data: { email: `arc_admin_${tag}@m15.local`, role: "ADMIN", name: "운영자" } });
    const b = await db.user.create({ data: { email: `arc_broker_${tag}@m15.local`, role: "BROKER", officeId: office.id, name: "중개사" } });
    admin = { id: a.id, role: "ADMIN" };
    broker = { id: b.id, role: "BROKER", officeId: office.id };
    const { nextListingNo } = await import("@/server/listings/number");
    const prop = await db.property.create({ data: { addrBase: `노형동 ${tag}`, buildingName: "테스트빌", ho: "201", normalizedKey: `k|${tag}|201`, buildingKey: `k|${tag}`, createdBy: b.id } });
    const lA = await db.listing.create({ data: { listingNo: await nextListingNo(db, "rent"), sec: "rent", ptype: "apt", area: "nohyeong", officeId: office.id, status: "approved", createdBy: b.id, approvedAt: new Date(), propertyId: prop.id } });
    const lB = await db.listing.create({ data: { listingNo: await nextListingNo(db, "rent"), sec: "rent", ptype: "apt", area: "nohyeong", officeId: office.id, status: "draft", createdBy: b.id, addr: "제주시 연동 1" } });
    listingA = lA.id;
    listingB = lB.id;
    listingNoA = lA.listingNo;

    await up("ready.jpg", listingA, JPEG(30_000, 1));
    await up("ready.mp4", listingA, MP4(200_000, 2));
    await up("unused.jpg", listingA, JPEG(20_000, 3));
    await up("processing.mp4", listingA, MP4(50_000, 4));
    await up("contract.pdf", listingA, PDF(5_000, 5), { purpose: "contract" });
    await up("doc.pdf", listingA, PDF(6_000, 6));
    await up("recent.jpg", listingA, JPEG(10_000, 7));
    await up("b1.jpg", listingB, JPEG(11_000, 8));
    await up("b2.jpg", listingB, JPEG(12_000, 9));
    await up("shared.jpg", listingB, JPEG(13_000, 10));
    await promote("ready.jpg", { ready: true, category: "living" });
    await promote("ready.mp4", { ready: true });
    await promote("processing.mp4", { ready: false, pointAtRaw: true });
    // another listing's media row still uses this raw file (e.g. an import copy) → never eligible
    const shared = await db.rawAsset.findUniqueOrThrow({ where: { id: ids["shared.jpg"] } });
    await db.media.create({ data: { listingId: listingA, ownerType: "LISTING", ownerId: listingA, category: "room", kind: "photo", storageKey: shared.storageKey, mime: "image/jpeg", sizeBytes: 9, processStatus: "ready", uploadedBy: admin.id } });
    for (const n of Object.keys(ids)) if (n !== "recent.jpg") await db.rawAsset.update({ where: { id: ids[n] }, data: { createdAt: old } });
  }, 60_000);
  afterAll(async () => {
    await db?.$disconnect();
    if (storageDir) await rm(storageDir, { recursive: true, force: true });
  });

  it("eligibility: promoted+ready or unused, old enough; contract copies, documents, processing / shared files excluded", async () => {
    const e = await svc.archive.findEligible(db, { listingIds: [listingA, listingB] });
    const names = Object.fromEntries(Object.entries(ids).map(([n, id]) => [id, n]));
    expect(e.map((x) => names[x.asset.id]).sort()).toEqual(["b1.jpg", "b2.jpg", "ready.jpg", "ready.mp4", "unused.jpg"]);
    expect(e.find((x) => x.asset.id === ids["ready.jpg"])).toMatchObject({ category: "living", reason: "promoted" });
    expect(e.find((x) => x.asset.id === ids["unused.jpg"])).toMatchObject({ category: "raw", reason: "unused" });

    const ov = await svc.archive.archiveOverview(admin, { listing: listingNoA.toLowerCase() });
    expect(ov.listings).toHaveLength(1);
    expect(ov.listings[0]).toMatchObject({ listingNo: listingNoA, count: 3, photos: 2, videos: 1, promoted: 2, unused: 1, bytes: 250_000 });
    expect(ov.listings[0]!.propertyNo).toMatch(/^P-\d{5}$/);
    expect(ov.listings[0]!.address).toContain("테스트빌");
    expect(ov.settings).toEqual({ minAgeDays: 30, purgeWindowDays: 7 });
    // period filter (KST dates)
    const today = new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10);
    expect((await svc.archive.archiveOverview(admin, { listing: listingNoA, from: today })).totals.count).toBe(0);
    expect(await code(svc.archive.archiveOverview(admin, { from: "2026-02-30" }))).toBe("VALIDATION");
    // the age threshold is a setting
    await svc.settings.setSetting(db, "raw.archive.minAgeDays", 0, admin, { reason: "test" });
    expect((await svc.archive.findEligible(db, { listingIds: [listingA] })).map((x) => x.asset.id)).toContain(ids["recent.jpg"]);
    await svc.settings.setSetting(db, "raw.archive.minAgeDays", 30, admin, { reason: "test restore" });
  });

  it("permissions: ADMIN only (BROKER refused everywhere)", async () => {
    expect(await code(svc.archive.archiveOverview(broker, {}))).toBe("FORBIDDEN");
    expect(await code(svc.archive.archivableSummary(broker))).toBe("FORBIDDEN");
    expect(await code(svc.archive.createArchiveBatch(broker, { all: true }, "ip"))).toBe("FORBIDDEN");
    expect(await code(svc.archive.streamArchiveZip(broker, "x", "ip"))).toBe("FORBIDDEN");
    expect(await code(svc.archive.confirmArchivePurge(broker, { batchId: "x", code: "x", saved: true }, "ip"))).toBe("FORBIDDEN");
    expect(await code(svc.backup.startDbBackup(broker, "ip", { databaseUrl: URL }))).toBe("FORBIDDEN");
  });

  it("ZIP streams intact (sha256 per file, manifest), then confirm → archived, files removed, processed media kept, 410, once only", async () => {
    const { batch } = await svc.archive.createArchiveBatch(admin, { listingIds: [listingA] }, "ip");
    expect(batch).toMatchObject({ state: "ready", code: null, fileCount: 3, totalBytes: 250_000 });
    // not downloaded yet
    expect(await code(svc.archive.confirmArchivePurge(admin, { batchId: batch.id, code: "AAAA-AAAA", saved: true }, "ip"))).toBe("BATCH_NOT_DOWNLOADED");

    const z = await svc.archive.streamArchiveZip(admin, batch.id, "ip");
    const buf = await readAll(z.stream);
    expect(z.size).toBe(buf.length); // Content-Length computed up front
    const files = await unzip(buf);
    const row = await db.rawArchiveBatch.findUniqueOrThrow({ where: { id: batch.id } });
    expect(z.filename).toBe(`m15-raw-${row.code}-${new Date(row.createdAt.getTime() + 9 * 3600_000).toISOString().slice(0, 10).replace(/-/g, "")}.zip`);
    expect(row.zipSha256).toBe(sha(buf));
    expect(Number(row.zipBytes)).toBe(buf.length);
    expect(row.downloadCompletedAt).not.toBeNull();
    const prop = (await db.listing.findUniqueOrThrow({ where: { id: listingA }, include: { property: true } })).property!;
    const folder = `${listingNoA}_${prop.propertyNo}`;
    expect([...files.keys()].sort()).toEqual(["manifest.csv", `${folder}/living/ready.jpg`, `${folder}/main/ready.mp4`, `${folder}/raw/unused.jpg`].sort());
    for (const [n, p] of [["ready.jpg", `${folder}/living/ready.jpg`], ["ready.mp4", `${folder}/main/ready.mp4`], ["unused.jpg", `${folder}/raw/unused.jpg`]] as const) {
      expect(sha(files.get(p)!)).toBe(sha(bytes[n]!));
    }
    const manifest = files.get("manifest.csv")!.toString("utf8").replace(/^﻿/, "").trim().split("\r\n");
    expect(manifest[0]).toBe("batchCode,listingNo,propertyNo,address,zipPath,originalName,sha256,size,uploadedAt,uploader,category,rawAssetId");
    expect(manifest).toHaveLength(4);
    const line = manifest.find((l) => l.includes("unused.jpg"))!;
    expect(line).toContain(`"${sha(bytes["unused.jpg"]!)}"`);
    expect(line).toContain(`"${row.code}"`);
    expect(line).toContain('"운영자"');
    // deterministic: a re-download yields the same ZIP
    const again = await readAll((await svc.archive.streamArchiveZip(admin, batch.id, "ip")).stream);
    expect(sha(again)).toBe(row.zipSha256);
    const view = await svc.archive.getArchiveBatch(admin, batch.id);
    expect(view).toMatchObject({ state: "downloaded", code: row.code, downloadCount: 2 });

    // confirm rules
    expect(await code(svc.archive.confirmArchivePurge(admin, { batchId: batch.id, code: row.code, saved: false }, "ip"))).toBe("SAVE_NOT_CONFIRMED");
    expect(await code(svc.archive.confirmArchivePurge(admin, { batchId: batch.id, code: "ZZZZ-ZZZZ", saved: true }, "ip"))).toBe("CODE_MISMATCH");
    expect(await code(svc.archive.confirmArchivePurge(admin, { batchId: batch.id, code: row.code, saved: true }, "ip", new Date(Date.now() + 8 * DAY)))).toBe("BATCH_EXPIRED");

    const rawRows = await db.rawAsset.findMany({ where: { id: { in: [ids["ready.jpg"]!, ids["ready.mp4"]!, ids["unused.jpg"]!] } } });
    const media = await db.media.findMany({ where: { listingId: listingA } });
    for (const r of rawRows) expect(await exists(r.storageKey)).toBe(true);

    const res = await svc.archive.confirmArchivePurge(admin, { batchId: batch.id, code: row.code.toLowerCase().replace("-", " "), saved: true }, "ip");
    expect(res).toMatchObject({ archived: 3, skipped: [], deletedKeys: 3 });
    for (const r of rawRows) {
      expect(await exists(r.storageKey)).toBe(false);
      const after = await db.rawAsset.findUniqueOrThrow({ where: { id: r.id } });
      expect(after).toMatchObject({ status: "archived", archiveBatchId: batch.id, statusBeforeArchive: r.status });
      expect(after.archivedAt).not.toBeNull();
    }
    // processed customer media untouched
    for (const m of media) expect(await exists(m.storageKey)).toBe(true);
    // other raws untouched (processing video still served from its raw file; contract copy; document)
    for (const n of ["processing.mp4", "contract.pdf", "doc.pdf", "recent.jpg"]) {
      const r = await db.rawAsset.findUniqueOrThrow({ where: { id: ids[n] } });
      expect(r.status).not.toBe("archived");
      expect(await exists(r.storageKey)).toBe(true);
    }

    // 410 for archived originals
    expect(await err(svc.raw.authorizeRawDownload(admin, ids["unused.jpg"]!, "ip"))).toEqual({ code: "RAW_ARCHIVED", status: 410 });
    expect(await err(svc.raw.authorizeRawDownload(broker, ids["ready.jpg"]!, "ip"))).toEqual({ code: "RAW_ARCHIVED", status: 410 });
    expect(await code(svc.raw.promoteRawAsset(admin, ids["unused.jpg"]!, { category: "main" }, "ip"))).toBe("RAW_ARCHIVED");
    expect(await code(svc.raw.deleteRawAsset(admin, ids["unused.jpg"]!, "ip"))).toBe("RAW_IN_USE");
    // once only; no more downloads of a purged batch
    expect(await code(svc.archive.confirmArchivePurge(admin, { batchId: batch.id, code: row.code, saved: true }, "ip"))).toBe("BATCH_ALREADY_PURGED");
    expect(await err(svc.archive.streamArchiveZip(admin, batch.id, "ip"))).toEqual({ code: "BATCH_PURGED", status: 410 });
    // no longer eligible; audit trail
    expect((await svc.archive.findEligible(db, { listingIds: [listingA] })).length).toBe(0);
    const audits = await db.auditLog.findMany({ where: { targetId: batch.id }, select: { action: true } });
    expect(audits.map((a) => a.action).sort()).toEqual(["raw.archive.batch.create", "raw.archive.download", "raw.archive.download", "raw.archive.purge"]);
  });

  it("re-import: uploading the same bytes on the same listing revives the archived row", async () => {
    const r = await up("unused-again.jpg", listingA, bytes["unused.jpg"]!);
    expect(r).toMatchObject({ duplicate: true, revived: true });
    expect(r.asset.id).toBe(ids["unused.jpg"]);
    const row = await db.rawAsset.findUniqueOrThrow({ where: { id: ids["unused.jpg"] } });
    expect(row).toMatchObject({ status: "uploaded", archivedAt: null, statusBeforeArchive: null, originalName: "unused.jpg" });
    expect(await exists(row.storageKey)).toBe(true);
    expect((await svc.raw.authorizeRawDownload(admin, row.id, "ip")).storageKey).toBe(row.storageKey);
    // promoted original comes back in_use
    const r2 = await up("ready-again.mp4", listingA, bytes["ready.mp4"]!);
    expect(r2).toMatchObject({ revived: true });
    expect((await db.rawAsset.findUniqueOrThrow({ where: { id: ids["ready.mp4"] } })).status).toBe("in_use");
    // same bytes on ANOTHER listing → a new, separate row (no cross-listing revive)
    const r3 = await up("other.jpg", listingB, bytes["ready.jpg"]!);
    expect(r3.duplicate).toBe(false);
    expect((await db.rawAsset.findUniqueOrThrow({ where: { id: ids["ready.jpg"] } })).status).toBe("archived");
    expect(await code(svc.raw.authorizeRawDownload(admin, ids["ready.jpg"]!, "ip"))).toBe("RAW_ARCHIVED");
    const audit = await db.auditLog.findFirst({ where: { action: "listing.raw.revive", targetId: listingA } });
    expect(audit).not.toBeNull();
  });

  it("refcount-safe purge: an original that got referenced / changed after download is skipped and kept", async () => {
    const { batch } = await svc.archive.createArchiveBatch(admin, { listingIds: [listingB] }, "ip");
    expect(batch.fileCount).toBe(2); // b1, b2 (shared + fresh other.jpg excluded)
    await readAll((await svc.archive.streamArchiveZip(admin, batch.id, "ip")).stream);
    const row = await db.rawArchiveBatch.findUniqueOrThrow({ where: { id: batch.id } });
    // after the download, b1's file starts being served by a media row (e.g. promoted video pointing at the raw)
    const b1 = await db.rawAsset.findUniqueOrThrow({ where: { id: ids["b1.jpg"] } });
    const b2 = await db.rawAsset.findUniqueOrThrow({ where: { id: ids["b2.jpg"] } });
    await db.media.create({ data: { listingId: listingB, ownerType: "LISTING", ownerId: listingB, category: "main", kind: "photo", storageKey: b1.storageKey, mime: "image/jpeg", sizeBytes: 9, processStatus: "uploaded", uploadedBy: admin.id } });
    const res = await svc.archive.confirmArchivePurge(admin, { batchId: batch.id, code: row.code, saved: true }, "ip");
    expect(res).toMatchObject({ archived: 1, skipped: [b1.id], deletedKeys: 1 });
    expect(await exists(b1.storageKey)).toBe(true);
    expect((await db.rawAsset.findUniqueOrThrow({ where: { id: b1.id } })).status).toBe("uploaded");
    expect(await exists(b2.storageKey)).toBe(false);
    // deleteUnreferencedKeys never removes a key a media row still uses, even for an archived raw row
    const { deleteUnreferencedKeys } = await import("@/server/media/refs");
    await db.rawAsset.update({ where: { id: b1.id }, data: { status: "archived" } });
    expect((await deleteUnreferencedKeys([b1.storageKey])).kept).toEqual([b1.storageKey]);
    expect(await exists(b1.storageKey)).toBe(true);
    await db.rawAsset.update({ where: { id: b1.id }, data: { status: "uploaded" } });
  });

  it("stale batch / tampered file: download refused or aborted, nothing recorded", async () => {
    await db.media.deleteMany({ where: { listingId: listingB, storageKey: (await db.rawAsset.findUniqueOrThrow({ where: { id: ids["b1.jpg"] } })).storageKey } });
    await db.media.deleteMany({ where: { listingId: listingA, kind: "photo", category: "room" } }); // shared.jpg becomes eligible
    const { batch } = await svc.archive.createArchiveBatch(admin, { listingIds: [listingB] }, "ip");
    expect(batch.fileCount).toBe(2); // b1, shared (other.jpg is too recent)
    // tamper one stored original → the ZIP stream errors (sha256 mismatch), the batch stays un-downloaded
    const shared = await db.rawAsset.findUniqueOrThrow({ where: { id: ids["shared.jpg"] } });
    const p = path.join(storageDir, shared.storageKey);
    const orig = await readFile(p);
    const bad = Buffer.from(orig);
    bad[100] = bad[100]! ^ 0xff;
    await writeFile(p, bad);
    await expect(readAll((await svc.archive.streamArchiveZip(admin, batch.id, "ip")).stream)).rejects.toThrow(/sha256/);
    expect((await db.rawArchiveBatch.findUniqueOrThrow({ where: { id: batch.id } })).downloadCompletedAt).toBeNull();
    await writeFile(p, orig);
    // an item discarded after the batch was made → stale
    await svc.raw.deleteRawAsset(admin, ids["b1.jpg"]!, "ip");
    expect(await code(svc.archive.streamArchiveZip(admin, batch.id, "ip"))).toBe("BATCH_STALE");
    expect(await code(svc.archive.createArchiveBatch(admin, { listingIds: ["nope"] }, "ip"))).toBe("NOTHING_TO_ARCHIVE");
    expect(await code(svc.archive.createArchiveBatch(admin, {}, "ip"))).toBe("VALIDATION");
  });

  it("dashboard summary counts archivable bytes (no deletion)", async () => {
    const s = await svc.archive.archivableSummary(admin);
    expect(s.count).toBeGreaterThanOrEqual(2);
    expect(s.bytes).toBeGreaterThan(0);
  });

  it("DB backup: 501 without pg_dump", async () => {
    const prev = process.env.PG_DUMP_PATH;
    process.env.PG_DUMP_PATH = "/nonexistent/pg_dump";
    try {
      expect(await err(svc.backup.startDbBackup(admin, "ip", { databaseUrl: URL }))).toEqual({ code: "PG_DUMP_MISSING", status: 501 });
    } finally {
      if (prev === undefined) delete process.env.PG_DUMP_PATH;
      else process.env.PG_DUMP_PATH = prev;
    }
    expect(await db.auditLog.count({ where: { action: "db.backup.download" } })).toBe(0);
  });

  it.runIf(HAS_PG_DUMP)("DB backup: pg_dump -Fc stream, PII-logged, 1 per 10 minutes; a failed start frees the slot", async () => {
    // connection failure before any byte → 502, slot released
    const badUrl = URL!.replace(/\/([^/?]+)(\?|$)/, "/m15_no_such_db_x$2");
    expect(await code(svc.backup.startDbBackup(admin, "ip", { databaseUrl: badUrl }))).toBe("DB_BACKUP_FAILED");
    const b = await svc.backup.startDbBackup(admin, "ip", { databaseUrl: URL });
    expect(b.filename).toMatch(/^m15-db-\d{8}-\d{4}\.dump$/);
    const dump = await readAll(b.stream);
    expect(dump.subarray(0, 5).toString("latin1")).toBe("PGDMP");
    expect(dump.length).toBeGreaterThan(10_000);
    expect(await err(svc.backup.startDbBackup(admin, "ip", { databaseUrl: URL }))).toMatchObject({ code: "DB_BACKUP_RATE_LIMIT", status: 429 });
    expect(await db.piiAccessLog.count({ where: { actorId: admin.id, targetType: "database", purpose: "db_backup_download" } })).toBe(2);
    await new Promise((r) => setTimeout(r, 200));
    expect(await db.auditLog.count({ where: { action: "db.backup.completed" } })).toBe(1);
    // after 10 minutes another one is allowed
    const later = await svc.backup.startDbBackup(admin, "ip", { databaseUrl: URL, now: new Date(Date.now() + 11 * 60_000) });
    await later.stream.cancel();
  }, 60_000);
});
