/**
 * Media processing job (HANDOFF 2.9): run by the worker every tick and by POST /api/admin/jobs/run.
 *
 * There is no generic job table (translation_jobs is translation-specific; schema changes are out of scope), so this
 * is a SCAN-BASED job over `media`:
 *   lane "video"  : kind=video, processStatus uploaded | processing   → transcode + poster → ready
 *   lane "photo"  : kind=photo, processStatus uploaded               → downscale + 480 px thumb → ready
 *                   kind=photo|video, processStatus ready, no thumbKey → thumbnail / poster backfill (seed, legacy rows)
 * Concurrency: each row is processed while holding a SESSION advisory lock (pg_try_advisory_lock on a dedicated
 * connection) — two workers never process the same row, and a row left in `processing` by a crashed worker is
 * detected immediately (its lock is gone) and retried, counted as an attempt (INTERRUPTED).
 * Attempts / errors / trim requests live in audit_logs (targetType "media"):
 *   media.process.request {trimStartSec}  — trim window requested (raw promotion); implies trimming is accepted
 *   media.process.error   {attempt, code, message}
 *   media.process.failed  {code}          — retries exhausted / permanent error → processStatus failed, flag failed:<CODE>
 *                                           (rows already `ready` — thumbnail backfill — stay ready); never scanned again
 *   media.process.done    {...}           — outputs, timings, original key (kept)
 * The ORIGINAL upload is kept (not deleted) — see mediaFileKeys(); raw originals (raw/…) are never touched.
 */
import { randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeWebReadableStream } from "node:stream/web";
import { Client } from "pg";
import { writeAudit, type AuditInput } from "../audit";
import { MEDIA_PROCESS } from "../config";
import { getDb, Prisma, type Db, type Media, type Tx } from "../db";
import { getSetting } from "../settings";
import { getStorage, type StorageAdapter } from "../storage";
import { MediaProcessError, ToolMissingError, ffmpegBin, runTool } from "./ffmpeg";
import { posterArgs, processPhotoFile, transcodeVideo } from "./transcode";

export type PhotoFields = { storageKey?: string; mime?: string; sizeBytes?: number; thumbKey: string; width: number; height: number; processStatus: "ready" };
import { mediaPrefix } from "./keys";
import { deleteUnreferencedKeys } from "./refs";
import { probeFile } from "./probe";

export { mediaFileKeys, mediaPrefix } from "./keys";

/** advisory lock namespace (first int of the two-int key) */
const LOCK_NS = 0x6d15;
const AUDIT_TARGET = "media";

export interface LaneResult {
  processed: number;
  failed: number;
  retry: number;
  skipped: number;
}
export interface MediaJobsResult {
  videos: LaneResult;
  photos: LaneResult;
  errors: string[];
}

const lane = (): LaneResult => ({ processed: 0, failed: 0, retry: 0, skipped: 0 });

/** Records a processing request (trim window) for the pipeline — call inside the transaction that created the row. */
export async function requestMediaProcessing(tx: Tx | Db, actor: AuditInput["actor"], mediaId: string, req: { trimStartSec: number; source?: string }, ip?: string) {
  await writeAudit(tx, { actor, action: "media.process.request", targetType: AUDIT_TARGET, targetId: mediaId, after: { trimStartSec: req.trimStartSec, allowTrim: true, source: req.source ?? null }, ip });
}

async function lastTrimRequest(db: Db, mediaId: string): Promise<{ startSec: number } | null> {
  const r = await db.auditLog.findFirst({ where: { targetType: AUDIT_TARGET, targetId: mediaId, action: "media.process.request" }, orderBy: { id: "desc" } });
  if (!r) return null;
  const v = Number((r.after as { trimStartSec?: unknown } | null)?.trimStartSec ?? 0);
  return { startSec: Number.isFinite(v) && v > 0 ? v : 0 };
}

const errorCount = (db: Db, mediaId: string) => db.auditLog.count({ where: { targetType: AUDIT_TARGET, targetId: mediaId, action: "media.process.error" } });

async function download(storage: StorageAdapter, key: string, file: string) {
  const obj = await storage.get(key);
  if (!obj) throw new MediaProcessError("SOURCE_MISSING", `stored file not found: ${key}`, true);
  await pipeline(Readable.fromWeb(obj.stream as unknown as NodeWebReadableStream<Uint8Array>), createWriteStream(file));
}

async function upload(storage: StorageAdapter, key: string, file: string, mime: string) {
  await storage.putStream(key, Readable.toWeb(createReadStream(file)) as unknown as ReadableStream<Uint8Array>, mime);
}

const extOf = (key: string) => key.slice(key.lastIndexOf(".") + 1).replace(/[^a-z0-9]/gi, "").slice(0, 5) || "bin";
const tagOf = () => randomBytes(4).toString("hex");
const workDir = () => mkdtemp(path.join(process.env.MEDIA_TMP_DIR ?? os.tmpdir(), "m15media-"));

class Locker {
  private client: Client | null = null;
  async lock(id: string): Promise<boolean> {
    if (!this.client) {
      this.client = new Client({ connectionString: process.env.DATABASE_URL });
      await this.client.connect();
    }
    const r = await this.client.query<{ ok: boolean }>("SELECT pg_try_advisory_lock($1, hashtext($2)) AS ok", [LOCK_NS, id]);
    return r.rows[0]?.ok === true;
  }
  async unlock(id: string) {
    await this.client?.query("SELECT pg_advisory_unlock($1, hashtext($2))", [LOCK_NS, id]).catch(() => {});
  }
  async close() {
    await this.client?.end().catch(() => {});
    this.client = null;
  }
}

type Candidate = { id: string };

async function candidates(db: Db, laneName: "video" | "photo", limit: number, onlyId?: string): Promise<Candidate[]> {
  const cond =
    laneName === "video"
      ? Prisma.sql`m.kind = 'video' AND m.process_status IN ('uploaded', 'processing')`
      : Prisma.sql`((m.kind = 'photo' AND m.process_status = 'uploaded') OR (m.process_status = 'ready' AND m.thumb_key IS NULL))`;
  const only = onlyId ? Prisma.sql`AND m.id = ${onlyId}` : Prisma.empty;
  return db.$queryRaw<Candidate[]>`
    SELECT m.id FROM media m
    WHERE ${cond} ${only}
      AND NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.target_type = ${AUDIT_TARGET} AND a.target_id = m.id AND a.action = 'media.process.failed')
    ORDER BY m.created_at, m.id
    LIMIT ${limit}`;
}

/** Process pending media. `mediaId` restricts the run to one row (tests / admin). */
export async function runMediaJobs(opts: { db?: Db; mediaId?: string; videoLimit?: number; photoLimit?: number } = {}): Promise<MediaJobsResult> {
  const db = opts.db ?? getDb();
  const res: MediaJobsResult = { videos: lane(), photos: lane(), errors: [] };
  const storage = getStorage();
  const locker = new Locker();
  try {
    const videoLimit = opts.videoLimit ?? MEDIA_PROCESS.VIDEO.BATCH;
    let done = 0;
    // over-fetch: rows locked by another worker are skipped
    for (const c of await candidates(db, "video", videoLimit * 5, opts.mediaId)) {
      if (done >= videoLimit) break;
      if (!(await locker.lock(c.id))) {
        res.videos.skipped++;
        continue;
      }
      try {
        const outcome = await processVideo(db, storage, c.id);
        if (outcome === "skip") res.videos.skipped++;
        else {
          done++;
          tally(res.videos, res.errors, c.id, outcome);
        }
      } finally {
        await locker.unlock(c.id);
      }
    }
    const photoLimit = opts.photoLimit ?? MEDIA_PROCESS.PHOTO.BATCH;
    done = 0;
    for (const c of await candidates(db, "photo", photoLimit * 2, opts.mediaId)) {
      if (done >= photoLimit) break;
      if (!(await locker.lock(c.id))) {
        res.photos.skipped++;
        continue;
      }
      try {
        const outcome = await processStill(db, storage, c.id);
        if (outcome === "skip") res.photos.skipped++;
        else {
          done++;
          tally(res.photos, res.errors, c.id, outcome);
        }
      } finally {
        await locker.unlock(c.id);
      }
    }
  } finally {
    await locker.close();
  }
  return res;
}

type Outcome = "skip" | "ready" | { retry: string } | { failed: string } | { toolMissing: string };

function tally(l: LaneResult, errors: string[], id: string, o: Exclude<Outcome, "skip">) {
  if (o === "ready") l.processed++;
  else if ("retry" in o) {
    l.retry++;
    errors.push(`${id}: ${o.retry}`);
  } else if ("failed" in o) {
    l.failed++;
    errors.push(`${id}: ${o.failed}`);
  } else {
    l.skipped++;
    errors.push(`${id}: ${o.toolMissing}`);
  }
}

/**
 * Failure bookkeeping. ToolMissing → back to `uploaded`, attempt not counted. Otherwise an error row is written;
 * permanent errors or MAX_ATTEMPTS → processStatus failed (videos; photos still `uploaded`) + flag failed:<CODE>.
 * Rows already `ready` (thumbnail backfill) stay ready — the scan stops once MAX_ATTEMPTS errors exist.
 */
async function fail(db: Db, m: Media, fromStatus: Media["processStatus"], e: unknown): Promise<Outcome> {
  const restore = fromStatus === "processing" ? "uploaded" : fromStatus;
  if (e instanceof ToolMissingError) {
    await db.media.updateMany({ where: { id: m.id, processStatus: "processing" }, data: { processStatus: restore } });
    return { toolMissing: e.message };
  }
  const code = e instanceof MediaProcessError ? e.code : "TRANSCODE_FAILED";
  const message = (e instanceof Error ? e.message : String(e)).slice(0, MEDIA_PROCESS.STDERR_TAIL);
  const attempt = (await errorCount(db, m.id)) + 1;
  const permanent = e instanceof MediaProcessError && e.permanent;
  const giveUp = permanent || attempt >= MEDIA_PROCESS.MAX_ATTEMPTS;
  await db.$transaction(async (tx) => {
    await writeAudit(tx, { actor: null, action: "media.process.error", targetType: AUDIT_TARGET, targetId: m.id, after: { attempt, code, message, listingId: m.listingId, permanent } });
    if (giveUp) {
      const toFailed = restore !== "ready";
      if (toFailed) await tx.media.updateMany({ where: { id: m.id, processStatus: { in: ["processing", "uploaded"] } }, data: { processStatus: "failed", flag: `failed:${code}` } });
      else await tx.media.updateMany({ where: { id: m.id, processStatus: "processing" }, data: { processStatus: restore } });
      await writeAudit(tx, {
        actor: null, action: "media.process.failed", targetType: AUDIT_TARGET, targetId: m.id,
        before: { processStatus: fromStatus, flag: m.flag },
        after: toFailed ? { processStatus: "failed", flag: `failed:${code}`, attempts: attempt, code } : { processStatus: restore, thumbnail: "given up", attempts: attempt, code },
      });
    } else {
      await tx.media.updateMany({ where: { id: m.id, processStatus: "processing" }, data: { processStatus: restore } });
    }
  });
  return giveUp ? { failed: `${code}: ${message}` } : { retry: `${code}: ${message}` };
}

async function processVideo(db: Db, storage: StorageAdapter, id: string): Promise<Outcome> {
  const m0 = await db.media.findUnique({ where: { id } });
  if (!m0 || m0.kind !== "video" || (m0.processStatus !== "uploaded" && m0.processStatus !== "processing")) return "skip";
  let m = m0;
  if (m0.processStatus === "processing") {
    // we hold the lock → the worker that set `processing` is gone (crash / OOM / deploy): count it as an attempt
    const o = await fail(db, m0, "processing", new MediaProcessError("TRANSCODE_FAILED", "INTERRUPTED: previous run did not finish"));
    if (typeof o === "object" && "failed" in o) return o;
    m = await db.media.findUniqueOrThrow({ where: { id } });
  }
  const claimed = await db.media.updateMany({ where: { id, processStatus: "uploaded", storageKey: m.storageKey }, data: { processStatus: "processing" } });
  if (claimed.count !== 1) return "skip";
  const dir = await workDir();
  const newKeys: string[] = [];
  try {
    const input = path.join(dir, `in.${extOf(m.storageKey)}`);
    await download(storage, m.storageKey, input);
    const maxSeconds = await getSetting(db, "media.video.maxSeconds");
    const req = await lastTrimRequest(db, id);
    const r = await transcodeVideo(input, dir, { maxSeconds, trim: { allowed: m.flag === "needs_trim" || !!req, startSec: req?.startSec ?? 0 } });
    const tag = tagOf();
    const prefix = mediaPrefix(m);
    const videoKey = `${prefix}/${m.id}-${tag}.mp4`;
    const posterKey = `${prefix}/${m.id}-${tag}.jpg`;
    await upload(storage, videoKey, r.file, "video/mp4");
    newKeys.push(videoKey);
    await upload(storage, posterKey, r.poster, "image/jpeg");
    newKeys.push(posterKey);
    const data = {
      storageKey: videoKey, mime: "video/mp4", sizeBytes: r.sizeBytes, width: r.width, height: r.height, durationSec: Math.max(1, Math.round(r.durationSec)),
      thumbKey: posterKey, processStatus: "ready" as const, flag: m.flag === "needs_trim" ? null : m.flag,
    };
    const ok = await db.$transaction(async (tx) => {
      const u = await tx.media.updateMany({ where: { id, processStatus: "processing", storageKey: m.storageKey }, data });
      if (u.count !== 1) return false;
      await writeAudit(tx, {
        actor: null, action: "media.process.done", targetType: AUDIT_TARGET, targetId: id,
        before: { storageKey: m.storageKey, mime: m.mime, sizeBytes: m.sizeBytes, durationSec: m.durationSec, width: m.width, height: m.height, flag: m.flag, thumbKey: m.thumbKey },
        after: {
          ...data, listingId: m.listingId, originalKey: m.storageKey, ms: r.ms, mode: r.mode,
          source: { durationSec: r.source.durationSec, width: r.source.width, height: r.source.height, rotation: r.source.rotation, fps: r.source.fps, codec: r.source.videoCodec, audio: r.source.hasAudio },
          trim: r.plan.trimmed ? { startSec: r.plan.startSec, durationSec: r.plan.durationSec } : null,
        },
      });
      return true;
    });
    if (!ok) {
      for (const k of newKeys) await storage.delete(k).catch(() => {});
      return "skip"; // deleted / changed meanwhile
    }
    // the previous poster may be shared with media of another listing (이전 자료 불러오기) → refcount first
    if (m.thumbKey && m.thumbKey !== posterKey && !m.thumbKey.startsWith("raw/")) await deleteUnreferencedKeys([m.thumbKey], { db, storage });
    return "ready";
  } catch (e) {
    for (const k of newKeys) await storage.delete(k).catch(() => {});
    return fail(db, m, "processing", e);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** photos (uploaded → ready with downscale + thumb) and thumbnail / poster backfill for ready rows */
async function processStill(db: Db, storage: StorageAdapter, id: string): Promise<Outcome> {
  const m = await db.media.findUnique({ where: { id } });
  if (!m) return "skip";
  const backfill = m.processStatus === "ready" && !m.thumbKey;
  if (!backfill && !(m.kind === "photo" && m.processStatus === "uploaded")) return "skip";
  const dir = await workDir();
  const newKeys: string[] = [];
  try {
    const input = path.join(dir, `in.${extOf(m.storageKey)}`);
    await download(storage, m.storageKey, input);
    const tag = tagOf();
    const prefix = mediaPrefix(m);
    let data: Prisma.MediaUpdateManyMutationInput;
    if (m.kind === "video") {
      // poster for an already-ready (e.g. seeded) video
      const p = await probeFile(input);
      if (!p?.hasVideo) throw new MediaProcessError("PROBE_FAILED", "ffprobe could not read the video");
      const poster = path.join(dir, "poster.jpg");
      const at = (p.durationSec ?? 0) >= MEDIA_PROCESS.VIDEO.POSTER_AT_SEC * 2 ? MEDIA_PROCESS.VIDEO.POSTER_AT_SEC : 0;
      await runTool(ffmpegBin(), posterArgs(input, poster, at), { timeoutMs: MEDIA_PROCESS.PHOTO.TIMEOUT_MS, tool: "ffmpeg" });
      const key = `${prefix}/${m.id}-${tag}.jpg`;
      await upload(storage, key, poster, "image/jpeg");
      newKeys.push(key);
      data = { thumbKey: key };
    } else {
      const r = await storeProcessedPhoto(storage, { file: input, mime: m.mime, prefix, mediaId: m.id }, dir);
      newKeys.push(...r.keys);
      data = r.fields;
    }
    const ok = await db.$transaction(async (tx) => {
      const u = await tx.media.updateMany({ where: { id, processStatus: m.processStatus, storageKey: m.storageKey, thumbKey: m.thumbKey }, data });
      if (u.count !== 1) return false;
      await writeAudit(tx, { actor: null, action: "media.process.done", targetType: AUDIT_TARGET, targetId: id, before: { storageKey: m.storageKey, mime: m.mime, sizeBytes: m.sizeBytes, width: m.width, height: m.height, thumbKey: m.thumbKey, processStatus: m.processStatus }, after: { ...data, listingId: m.listingId, originalKey: m.storageKey, backfill } });
      return true;
    });
    if (!ok) {
      for (const k of newKeys) await storage.delete(k).catch(() => {});
      return "skip";
    }
    return "ready";
  } catch (e) {
    for (const k of newKeys) await storage.delete(k).catch(() => {});
    return fail(db, m, m.processStatus, e);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Photo processing + storage (worker, upload, raw promotion): file in → stored display copy (only when downscaled /
 * converted) + 480 px thumb. Returns the media fields to write and the new keys (for cleanup). Throws
 * MediaProcessError / ToolMissingError; nothing is left in storage on error.
 */
export async function storeProcessedPhoto(
  storage: StorageAdapter,
  input: { file: string; mime: string; prefix: string; mediaId: string; forceReencode?: boolean },
  dir: string,
): Promise<{ fields: PhotoFields; keys: string[] }> {
  const r = await processPhotoFile(input.file, input.mime, dir, { forceReencode: input.forceReencode });
  const tag = tagOf();
  const keys: string[] = [];
  try {
    const thumbKey = `${input.prefix}/${input.mediaId}-${tag}-t.jpg`;
    await upload(storage, thumbKey, r.thumb, "image/jpeg");
    keys.push(thumbKey);
    const fields: PhotoFields = { thumbKey, width: r.width, height: r.height, processStatus: "ready" };
    if (r.display) {
      const key = `${input.prefix}/${input.mediaId}-${tag}.${r.display.ext}`;
      await upload(storage, key, r.display.file, r.display.mime);
      keys.push(key);
      Object.assign(fields, { storageKey: key, mime: r.display.mime, sizeBytes: r.display.sizeBytes });
    }
    return { fields, keys };
  } catch (e) {
    for (const k of keys) await storage.delete(k).catch(() => {});
    throw e;
  }
}

export { workDir as mediaWorkDir };
