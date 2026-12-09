/**
 * 我要卖 (SELL_REQUEST) photos — 2026-12-02 owner decision. Since 2026-12-09 the same uploads (same table, limits,
 * private/sell/ storage, ADMIN-only visibility) also serve 帮我找 (FIND_REQUEST) photos of the wanted product.
 *
 * Flow (customers need no account):
 *  1. POST /api/public/inquiries/sell-photos (multipart, field `file`, one photo per request). Requires the visitor
 *     cookie (m15_vid). Type from magic bytes (JPEG / PNG / WebP / HEIC / HEIF), size ≤ setting
 *     sellRequest.photoMaxBytes, rate-limited per IP and visitor. The photo is processed right away with the media
 *     pipeline helper (processPhotoFile: HEIC → JPEG, long side ≤ 2048, EXIF orientation applied) and re-encoded as
 *     JPEG with every metadata segment removed (stripJpegMetadata — GPS / device data never stored). Only the
 *     processed JPEG + thumbnail are stored under private/sell/; the original upload is discarded.
 *     Response: a one-time token (only sha256(token) is stored) valid for SELL_PHOTO.TOKEN_TTL_MS, usable only
 *     with the same visitor cookie.
 *  2. POST /api/public/inquiries {kind: "SELL_REQUEST" | "FIND_REQUEST", photoTokens: [...]} links the photos (≤ setting
 *     sellRequest.maxPhotos) to the new inquiry in the same transaction.
 *  3. Unlinked uploads are deleted by the worker after SELL_PHOTO.UNUSED_RETENTION_MS (cleanupSellPhotos).
 * Visibility: ADMIN only (inquiry detail + GET /api/inquiries/:id/sell-photos/:photoId, PII-logged). Never public,
 * never returned to the uploader, never to brokers / interpreters / suppliers.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { logPiiAccess, writeAudit } from "../audit";
import { SELL_PHOTO } from "../config";
import { ApiError, badRequest, forbidden, notFound } from "../errors";
import { getDb, type Db, type SellRequestPhoto, type Tx } from "../db";
import { stripJpegMetadata } from "../media/exif";
import { MediaProcessError, ToolMissingError } from "../media/ffmpeg";
import { processPhotoFile } from "../media/transcode";
import { sniffRaw, RAW_SNIFF_BYTES } from "../raw/sniff";
import { can } from "../rbac/permissions";
import type { Actor } from "../rbac/ownership";
import { getSetting } from "../settings";
import { getStorage } from "../storage";
import { hashIp } from "../tracking/ip";
import { isVisitorId } from "../tracking/scan";

type DbLike = Db | Tx;

/** accepted upload formats (sniffed) */
export const SELL_PHOTO_MIMES = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"] as const;

const MIB = 1024 * 1024;
export const hashSellToken = (token: string) => createHash("sha256").update(token).digest("hex");
/** tokens are 32 random bytes, base64url (43 chars) */
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const isSellToken = (t: unknown): t is string => typeof t === "string" && TOKEN_RE.test(t);

/** Detects an accepted photo type from magic bytes (null = not accepted). */
export function sniffSellPhoto(head: Uint8Array): (typeof SELL_PHOTO_MIMES)[number] | null {
  const s = sniffRaw(head.subarray(0, RAW_SNIFF_BYTES));
  return s && (SELL_PHOTO_MIMES as readonly string[]).includes(s.mime) ? (s.mime as (typeof SELL_PHOTO_MIMES)[number]) : null;
}

// ───────────── in-process concurrency gate (ffmpeg is CPU heavy) ─────────────

let running = 0;
const waiting: (() => void)[] = [];
async function withSlot<T>(f: () => Promise<T>): Promise<T> {
  if (running >= SELL_PHOTO.MAX_CONCURRENT) await new Promise<void>((r) => waiting.push(r));
  running++;
  try {
    return await f();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

export interface SellPhotoLimits {
  maxPhotos: number;
  maxBytes: number;
}

export async function sellPhotoLimits(db: DbLike = getDb(), now = new Date()): Promise<SellPhotoLimits> {
  return { maxPhotos: await getSetting(db, "sellRequest.maxPhotos", now), maxBytes: await getSetting(db, "sellRequest.photoMaxBytes", now) };
}

const tooLarge = (max: number) => new ApiError(413, "FILE_TOO_LARGE", `사진이 너무 큽니다 (최대 ${Math.floor(max / MIB)}MB).`, { maxBytes: max });

/** Content-Length pre-check for the multipart request (before the body is read). */
export function checkSellUploadLength(contentLength: number | null, maxBytes: number) {
  if (contentLength === null) throw new ApiError(411, "LENGTH_REQUIRED", "Content-Length가 필요합니다.");
  if (contentLength > maxBytes + SELL_PHOTO.MULTIPART_SLACK_BYTES) throw tooLarge(maxBytes);
}

export interface SellUploadInput {
  bytes: Uint8Array;
  visitorId: string | null;
  ip: string | null;
  now?: Date;
}

/** Process + store one photo; returns the one-time token. See the module comment. */
export async function uploadSellPhoto(input: SellUploadInput, db: Db = getDb()) {
  const now = input.now ?? new Date();
  if (!isVisitorId(input.visitorId)) throw badRequest("VISITOR_REQUIRED", "페이지를 새로 고친 뒤 다시 올려 주세요.");
  const visitorId = input.visitorId;
  const { maxPhotos, maxBytes } = await sellPhotoLimits(db, now);
  if (maxPhotos <= 0) throw new ApiError(409, "SELL_PHOTOS_DISABLED", "지금은 사진을 받지 않습니다.");
  const b = input.bytes;
  if (b.byteLength === 0) throw badRequest("EMPTY_FILE", "빈 파일입니다.");
  if (b.byteLength > maxBytes) throw tooLarge(maxBytes);
  const mime = sniffSellPhoto(b);
  if (!mime) throw new ApiError(415, "UNSUPPORTED_TYPE", "JPG·PNG·WebP·HEIC 사진만 올릴 수 있습니다.");
  const pending = await db.sellRequestPhoto.count({ where: { visitorId, inquiryId: null, createdAt: { gt: new Date(now.getTime() - SELL_PHOTO.UNUSED_RETENTION_MS) } } });
  if (pending >= SELL_PHOTO.MAX_PENDING_PER_VISITOR) throw new ApiError(429, "TOO_MANY_PENDING", "올린 사진이 너무 많습니다. 잠시 후 다시 시도하세요.");

  const out = await withSlot(async () => {
    const dir = await mkdtemp(path.join(process.env.MEDIA_TMP_DIR ?? os.tmpdir(), "m15sell-"));
    try {
      const src = path.join(dir, "in.bin");
      await writeFile(src, b);
      const r = await processPhotoFile(src, mime, dir, { forceReencode: true, jpegOnly: true });
      if (!r.display || r.display.mime !== "image/jpeg") throw new MediaProcessError("OUTPUT_INVALID", "no JPEG output");
      const display = stripJpegMetadata(new Uint8Array(await readFile(r.display.file)));
      const thumb = stripJpegMetadata(new Uint8Array(await readFile(r.thumb)));
      if (!display || !thumb) throw new MediaProcessError("OUTPUT_INVALID", "re-encoded JPEG is malformed");
      return { display, thumb, width: r.width, height: r.height };
    } catch (e) {
      if (e instanceof ToolMissingError) throw new ApiError(503, "PHOTO_PROCESSING_UNAVAILABLE", "지금은 사진을 처리할 수 없습니다. 잠시 후 다시 시도하세요.");
      if (e instanceof MediaProcessError) throw new ApiError(422, "PHOTO_UNREADABLE", "사진을 읽을 수 없습니다. 다른 사진을 올려 주세요.", { reason: e.code });
      throw e;
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  const id = "sp" + randomBytes(10).toString("hex");
  const token = randomBytes(32).toString("base64url");
  const storageKey = `private/sell/${id}.jpg`;
  const thumbKey = `private/sell/${id}_t.jpg`;
  const storage = getStorage();
  const expiresAt = new Date(now.getTime() + SELL_PHOTO.TOKEN_TTL_MS);
  try {
    await storage.put(storageKey, out.display, "image/jpeg");
    await storage.put(thumbKey, out.thumb, "image/jpeg");
    await db.sellRequestPhoto.create({
      data: {
        id, tokenHash: hashSellToken(token), visitorId, ipHash: hashIp(input.ip), storageKey, thumbKey, mime: "image/jpeg", sourceMime: mime,
        sizeBytes: out.display.byteLength, width: out.width, height: out.height, expiresAt, createdAt: now,
      },
    });
  } catch (e) {
    await storage.delete(storageKey).catch(() => {});
    await storage.delete(thumbKey).catch(() => {});
    throw e;
  }
  return { token, expiresAt: expiresAt.toISOString(), width: out.width, height: out.height, sizeBytes: out.display.byteLength, maxPhotos };
}

/** DELETE /api/public/inquiries/sell-photos {token} — the uploader removes an unlinked photo. Idempotent. */
export async function deleteSellPhoto(token: unknown, visitorId: string | null, db: Db = getDb()) {
  if (!isSellToken(token) || !isVisitorId(visitorId)) return { deleted: false };
  const row = await db.sellRequestPhoto.findUnique({ where: { tokenHash: hashSellToken(token) } });
  if (!row || row.visitorId !== visitorId || row.inquiryId !== null) return { deleted: false };
  const r = await db.sellRequestPhoto.deleteMany({ where: { id: row.id, inquiryId: null } });
  if (r.count === 1) await deleteFiles(row);
  return { deleted: r.count === 1 };
}

async function deleteFiles(row: Pick<SellRequestPhoto, "storageKey" | "thumbKey">) {
  const storage = getStorage();
  await storage.delete(row.storageKey).catch(() => {});
  await storage.delete(row.thumbKey).catch(() => {});
}

/**
 * Submit: validates photoTokens and links them to the new inquiry (inside the submit transaction).
 * Every token must exist, belong to this visitor cookie, be unexpired and unused — otherwise 400 PHOTO_TOKEN_INVALID
 * (one generic error: which token failed / why is not revealed).
 */
export async function linkSellPhotos(tx: Tx, tokens: string[], ctx: { visitorId: string | null; inquiryId: string; maxPhotos: number; now: Date }) {
  const uniq = [...new Set(tokens)];
  if (uniq.length !== tokens.length) throw badRequest("PHOTO_TOKEN_DUPLICATE", "같은 사진을 두 번 보냈습니다.");
  if (uniq.length > ctx.maxPhotos) throw badRequest("TOO_MANY_PHOTOS", `사진은 최대 ${ctx.maxPhotos}장까지 보낼 수 있습니다.`, { maxPhotos: ctx.maxPhotos });
  if (!uniq.length) return 0;
  const invalid = () => badRequest("PHOTO_TOKEN_INVALID", "사진 업로드가 만료되었거나 올바르지 않습니다. 사진을 다시 올려 주세요.");
  if (!isVisitorId(ctx.visitorId) || uniq.some((t) => !isSellToken(t))) throw invalid();
  const hashes = uniq.map(hashSellToken);
  const rows = await tx.sellRequestPhoto.findMany({
    where: { tokenHash: { in: hashes }, visitorId: ctx.visitorId, inquiryId: null, expiresAt: { gt: ctx.now } },
    select: { id: true, tokenHash: true },
  });
  if (rows.length !== uniq.length) throw invalid();
  const byHash = new Map(rows.map((r) => [r.tokenHash, r.id]));
  for (const [sort, h] of hashes.entries()) {
    // conditional update: a concurrent submit with the same token links it at most once
    const u = await tx.sellRequestPhoto.updateMany({ where: { id: byHash.get(h)!, inquiryId: null }, data: { inquiryId: ctx.inquiryId, sort, linkedAt: ctx.now } });
    if (u.count !== 1) throw invalid();
  }
  return uniq.length;
}

// ───────────── staff (ADMIN only) ─────────────

export interface SellPhotoView {
  id: string;
  width: number;
  height: number;
  sizeBytes: number;
  /** full image (≤ 2048 px JPEG) — each request is PII-logged */
  url: string;
  thumbUrl: string;
}

export async function sellPhotoViews(db: DbLike, inquiryId: string): Promise<SellPhotoView[]> {
  const rows = await db.sellRequestPhoto.findMany({ where: { inquiryId }, orderBy: [{ sort: "asc" }, { createdAt: "asc" }] });
  return rows.map((r) => {
    const url = `/api/inquiries/${encodeURIComponent(inquiryId)}/sell-photos/${r.id}`;
    return { id: r.id, width: r.width, height: r.height, sizeBytes: r.sizeBytes, url, thumbUrl: `${url}?size=thumb` };
  });
}

/** GET /api/inquiries/:id/sell-photos/:photoId[?size=thumb] — ADMIN only; logs the access (pii_access_logs). */
export async function authorizeSellPhotoDownload(actor: Actor, inquiryId: string, photoId: string, size: "full" | "thumb", ip: string | null, db: Db = getDb()) {
  if (!can(actor.role, "inquiry:sell_photos")) throw forbidden();
  const row = await db.sellRequestPhoto.findUnique({ where: { id: photoId } });
  if (!row || row.inquiryId !== inquiryId) throw notFound();
  await logPiiAccess(db, { actor, targetType: "inquiry", targetId: inquiryId, fields: [size === "thumb" ? "sellPhoto.thumb" : "sellPhoto"], purpose: `inquiry.sell_photo:${photoId}`, ip });
  return { key: size === "thumb" ? row.thumbKey : row.storageKey, mime: row.mime, id: row.id };
}

// ───────────── worker ─────────────

/** Deletes uploads never linked to an inquiry once they are older than SELL_PHOTO.UNUSED_RETENTION_MS. */
export async function cleanupSellPhotos(opts: { db?: Db; now?: Date } = {}) {
  const db = opts.db ?? getDb();
  const now = opts.now ?? new Date();
  const rows = await db.sellRequestPhoto.findMany({
    where: { inquiryId: null, createdAt: { lt: new Date(now.getTime() - SELL_PHOTO.UNUSED_RETENTION_MS) } },
    select: { id: true, storageKey: true, thumbKey: true },
    orderBy: { createdAt: "asc" },
    take: SELL_PHOTO.CLEANUP_BATCH,
  });
  if (!rows.length) return { deleted: 0 };
  // rows first (still unlinked), then their files — a row linked meanwhile keeps its files
  const r = await db.sellRequestPhoto.deleteMany({ where: { id: { in: rows.map((x) => x.id) }, inquiryId: null } });
  const left = new Set((await db.sellRequestPhoto.findMany({ where: { id: { in: rows.map((x) => x.id) } }, select: { id: true } })).map((x) => x.id));
  for (const row of rows) if (!left.has(row.id)) await deleteFiles(row);
  if (r.count) await writeAudit(db, { actor: null, action: "sell_photo.cleanup", targetType: "sell_request_photo", targetId: "batch", after: { deleted: r.count }, ip: null });
  return { deleted: r.count };
}
