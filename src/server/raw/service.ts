/**
 * 자료 올리기 (raw material upload, HANDOFF 공인중개사 업무 흐름 2): brokers upload ORIGINAL files for a listing
 * without choosing a category; the platform sorts / edits them later. Raw assets are never public.
 *
 *  - upload streams request body → storage (no buffering), sha256 + size computed on the fly, magic bytes checked
 *    on the first bytes, size limits from settings raw.maxBytes.{video,photo,document}
 *  - purpose "contract" = 계약서 사본 (document only); every document download is written to pii_access_logs
 *  - ADMIN promotes a raw photo / video into listing media (category limits apply); photos are converted/downscaled
 *    on promotion, videos are transcoded by the worker (src/server/media/pipeline.ts)
 */
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeWebReadableStream } from "node:stream/web";
import { writeAudit, logPiiAccess } from "../audit";
import { ApiError, badRequest, forbidden, notFound } from "../errors";
import { getDb, Prisma, type RawAsset } from "../db";
import { UPLOAD } from "../config";
import { assertListingAccess, type Actor } from "../rbac/ownership";
import { can } from "../rbac/permissions";
import { getSetting } from "../settings";
import { getStorage } from "../storage";
import { deleteUnreferencedKeys } from "../media/refs";
import { checkMediaSlot, cleanNote, DEFECT_NOTE_KEYS, isMediaCategory, type DefectNotes } from "../media/rules";
import { DEFECT_LEVELS, type DefectLevel } from "@/lib/listing-fields";
import { getListing } from "../listings/service";
import { mediaWorkDir, requestMediaProcessing, storeProcessedPhoto } from "../media/pipeline";
import { cleanOriginalName, RAW_ALLOWED, RAW_SNIFF_BYTES, resolveRawKind, sniffRaw, type RawKind } from "./sniff";

export type RawPurpose = "listing" | "contract";

const MIB = 1024 * 1024;

export function isRawPurpose(v: unknown): v is RawPurpose {
  return v === "listing" || v === "contract";
}
export function isRawKind(v: unknown): v is RawKind {
  return v === "video" || v === "photo" || v === "document";
}

export async function rawLimits(db = getDb()): Promise<Record<RawKind, number>> {
  const video = await getSetting(db, "raw.maxBytes.video");
  const photo = await getSetting(db, "raw.maxBytes.photo");
  const document = await getSetting(db, "raw.maxBytes.document");
  return { video, photo, document };
}

function tooLarge(kind: RawKind, max: number) {
  return new ApiError(413, "FILE_TOO_LARGE", `파일이 너무 큽니다 (${kind === "video" ? "동영상" : kind === "photo" ? "사진" : "서류"} 최대 ${Math.floor(max / MIB)}MB).`, { kind, maxBytes: max });
}

/** uploader display names (users.name, else email) for a set of raw assets */
export async function uploaderNames(ids: string[]): Promise<Map<string, string>> {
  const uniq = [...new Set(ids)];
  if (!uniq.length) return new Map();
  const users = await getDb().user.findMany({ where: { id: { in: uniq } }, select: { id: true, name: true, nickname: true, role: true } });
  return new Map(users.map((u) => [u.id, u.name || u.nickname || u.role]));
}

export function serializeRawAsset(a: RawAsset, names?: Map<string, string>) {
  return {
    id: a.id,
    listingId: a.listingId,
    kind: a.kind,
    purpose: a.purpose,
    originalName: a.originalName,
    mime: a.mime,
    sizeBytes: Number(a.sizeBytes),
    sha256: a.sha256,
    uploadedBy: a.uploadedBy,
    /** display name of the uploader (null when not resolved) */
    uploaderName: names?.get(a.uploadedBy) ?? null,
    status: a.status,
    note: a.note,
    promotedMediaId: a.promotedMediaId,
    /** 원본 보관: set while status = archived (file is on the operator's PC; download → 410) */
    archivedAt: a.archivedAt?.toISOString() ?? null,
    archiveBatchId: a.archiveBatchId,
    /** staff-only download (Content-Disposition: attachment; ?inline=1 to preview) */
    downloadUrl: `/api/raw/${a.id}`,
    createdAt: a.createdAt.toISOString(),
    updatedAt: a.updatedAt.toISOString(),
  };
}

async function loadListingForRaw(actor: Actor, listingId: string, mode: "read" | "write") {
  if (!can(actor.role, "listing:raw")) throw forbidden();
  const l = await getDb().listing.findUnique({ where: { id: listingId }, select: { id: true, listingNo: true, sec: true, ptype: true, officeId: true, status: true } });
  // BROKER: own office, any status; ADMIN: all. 404 for other offices.
  assertListingAccess(actor, l, mode);
  return l!;
}

/** Reads from `reader` until at least `n` bytes (or EOF). Returns the chunks read. */
async function readHead(reader: ReadableStreamDefaultReader<Uint8Array>, n: number) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  let done = false;
  while (size < n) {
    const r = await reader.read();
    if (r.done) {
      done = true;
      break;
    }
    if (r.value?.byteLength) {
      chunks.push(r.value);
      size += r.value.byteLength;
    }
  }
  const head = new Uint8Array(size);
  let o = 0;
  for (const c of chunks) {
    head.set(c, o);
    o += c.byteLength;
  }
  return { chunks, head, done };
}

export interface RawUploadInput {
  body: ReadableStream<Uint8Array> | null;
  /** ?name= original file name (URL-decoded by the router) */
  name: string | null;
  /** Content-Length header (bytes) when sent */
  contentLength: number | null;
  /** Content-Type header (informational — the type is detected from magic bytes) */
  contentType: string | null;
  purpose?: RawPurpose;
  /** "document" marks an image as a paper scan (법정 표시 서류 사진) */
  kindHint?: RawKind | null;
  note?: string | null;
}

/**
 * PUT /api/listings/:id/raw?name=… — one file per request, raw bytes as the body. Streams to storage.
 * Returns { asset, duplicate } — duplicate=true when the same bytes (sha256) were already uploaded for this listing
 * and purpose (the new copy is discarded; the existing row is returned).
 */
export async function uploadRawAsset(actor: Actor, listingId: string, input: RawUploadInput, ip: string) {
  const purpose = input.purpose ?? "listing";
  const l = await loadListingForRaw(actor, listingId, "write");
  const ct = (input.contentType ?? "").toLowerCase();
  if (ct.startsWith("multipart/") || ct.startsWith("application/x-www-form-urlencoded"))
    throw badRequest("BAD_CONTENT_TYPE", "파일 자체를 요청 본문으로 보내세요 (multipart 아님).");
  if (!input.body) throw badRequest("EMPTY_FILE", "빈 파일입니다.");
  const limits = await rawLimits();
  const ceiling = purpose === "contract" ? limits.document : Math.max(limits.video, limits.photo, limits.document);
  if (input.contentLength !== null && input.contentLength > ceiling) {
    await input.body.cancel().catch(() => {});
    throw new ApiError(413, "FILE_TOO_LARGE", `파일이 너무 큽니다 (최대 ${Math.floor(ceiling / MIB)}MB).`, { maxBytes: ceiling });
  }
  if (input.contentLength === 0) throw badRequest("EMPTY_FILE", "빈 파일입니다.");

  const reader = input.body.getReader();
  let head: Awaited<ReturnType<typeof readHead>>;
  try {
    head = await readHead(reader, RAW_SNIFF_BYTES);
  } catch {
    throw badRequest("UPLOAD_INCOMPLETE", "업로드가 중간에 끊겼습니다. 다시 시도하세요.");
  }
  const fail = async (e: ApiError) => {
    await reader.cancel().catch(() => {});
    return e;
  };
  if (head.head.byteLength === 0) throw await fail(badRequest("EMPTY_FILE", "빈 파일입니다."));
  const sniffed = sniffRaw(head.head);
  const kind = sniffed ? resolveRawKind(sniffed, { purpose, hint: input.kindHint }) : null;
  if (!sniffed || !kind) {
    throw await fail(
      new ApiError(415, "UNSUPPORTED_TYPE", purpose === "contract"
        ? "계약서 사본은 PDF·JPG·PNG만 올릴 수 있습니다."
        : "지원하지 않는 파일 형식입니다 (동영상: MP4·MOV·WebM, 사진: JPG·PNG·WebP·HEIC, 서류: PDF·JPG·PNG).", { detected: sniffed?.mime ?? null, purpose, kindHint: input.kindHint ?? null }),
    );
  }
  const max = limits[kind];
  if (input.contentLength !== null && input.contentLength > max) throw await fail(tooLarge(kind, max));

  // head chunks + rest of the body → hash/count/limit → storage
  const hash = createHash("sha256");
  let size = 0;
  let overLimit = false;
  let pending = [...head.chunks];
  const source = new ReadableStream<Uint8Array>({
    async pull(c) {
      if (pending.length) {
        for (const ch of pending) c.enqueue(ch);
        pending = [];
        if (head.done) c.close();
        return;
      }
      const r = await reader.read();
      if (r.done) c.close();
      else c.enqueue(r.value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  const meter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, c) {
      size += chunk.byteLength;
      if (size > max) {
        overLimit = true;
        c.error(tooLarge(kind, max));
        return;
      }
      hash.update(chunk);
      c.enqueue(chunk);
    },
  });

  const id = "raw" + randomBytes(10).toString("hex");
  const key = purpose === "contract" ? `private/contracts/${listingId}/${id}.${sniffed.ext}` : `raw/${listingId}/${id}.${sniffed.ext}`;
  const storage = getStorage();
  try {
    await storage.putStream(key, source.pipeThrough(meter), sniffed.mime);
  } catch (e) {
    await storage.delete(key).catch(() => {});
    if (overLimit) throw tooLarge(kind, max);
    if (e instanceof ApiError) throw e;
    throw badRequest("UPLOAD_INCOMPLETE", "업로드가 중간에 끊겼습니다. 다시 시도하세요.");
  }
  if (input.contentLength !== null && size !== input.contentLength) {
    await storage.delete(key).catch(() => {});
    throw badRequest("UPLOAD_INCOMPLETE", "업로드가 중간에 끊겼습니다. 다시 시도하세요.", { expected: input.contentLength, received: size });
  }
  const sha256 = hash.digest("hex");
  const db = getDb();

  const dup = await db.rawAsset.findFirst({ where: { listingId, purpose, sha256, status: { not: "discarded" } }, orderBy: { createdAt: "asc" } });
  if (dup?.status === "archived") {
    // 원본 보관 re-import: the same bytes (manifest.csv sha256) on the same listing revive the archived row with the new copy
    const revived = await reviveArchivedRaw(actor, dup, key, l.listingNo, ip).catch(async (e) => {
      await storage.delete(key).catch(() => {});
      throw e;
    });
    if (revived) return { asset: serializeRawAsset(revived, await uploaderNames([revived.uploadedBy])), duplicate: true, revived: true };
    const cur = await db.rawAsset.findUniqueOrThrow({ where: { id: dup.id } });
    await storage.delete(key).catch(() => {});
    return { asset: serializeRawAsset(cur, await uploaderNames([cur.uploadedBy])), duplicate: true };
  }
  if (dup) {
    await storage.delete(key).catch(() => {});
    return { asset: serializeRawAsset(dup, await uploaderNames([dup.uploadedBy])), duplicate: true };
  }
  try {
    const row = await db.$transaction(async (tx) => {
      const row = await tx.rawAsset.create({
        data: {
          id, listingId, kind, purpose, originalName: cleanOriginalName(input.name, sniffed.ext), mime: sniffed.mime, sizeBytes: BigInt(size),
          storageKey: key, sha256, uploadedBy: actor.id, note: (input.note ?? "").trim().slice(0, 500),
        },
      });
      await writeAudit(tx, { actor, action: purpose === "contract" ? "listing.raw.upload.contract" : "listing.raw.upload", targetType: "listing", targetId: listingId, after: { ...row, listingNo: l.listingNo }, ip });
      return row;
    });
    return { asset: serializeRawAsset(row, await uploaderNames([row.uploadedBy])), duplicate: false };
  } catch (e) {
    await storage.delete(key).catch(() => {});
    throw e;
  }
}

/**
 * Re-import of an archived original (status archived → statusBeforeArchive): the row points at the freshly stored copy.
 * Returns null when another request revived it first (the caller then discards its copy).
 */
async function reviveArchivedRaw(actor: Actor, row: RawAsset, newKey: string, listingNo: string, ip: string) {
  return getDb().$transaction(async (tx) => {
    const restore = row.statusBeforeArchive === "in_use" ? "in_use" : "uploaded";
    const r = await tx.rawAsset.updateMany({
      where: { id: row.id, status: "archived" },
      data: { status: restore, storageKey: newKey, archivedAt: null, statusBeforeArchive: null },
    });
    if (r.count !== 1) return null;
    await writeAudit(tx, {
      actor, action: "listing.raw.revive", targetType: "listing", targetId: row.listingId,
      before: { rawAssetId: row.id, status: row.status, storageKey: row.storageKey, archivedAt: row.archivedAt, archiveBatchId: row.archiveBatchId },
      after: { rawAssetId: row.id, status: restore, storageKey: newKey, sha256: row.sha256, listingNo },
      ip,
    });
    return tx.rawAsset.findUniqueOrThrow({ where: { id: row.id } });
  });
}

export interface UploadUrlInput {
  name?: string | null;
  size: number;
  contentType?: string | null;
  purpose?: RawPurpose;
  kind?: RawKind | null;
}

/**
 * POST /api/listings/:id/raw/upload-url — tells the browser where to PUT one file. Pre-checks permission and the
 * declared size, so a 2 GiB upload that would be rejected fails before any byte is sent.
 *  - mode "proxy" (now): PUT the raw bytes to `url` (this server streams them to storage)
 *  - mode "direct" (W5, NCP Object Storage presigned PUT): PUT to the bucket, then POST `completeUrl`
 */
export async function getRawUploadUrl(actor: Actor, listingId: string, input: UploadUrlInput) {
  await loadListingForRaw(actor, listingId, "write");
  const purpose = input.purpose ?? "listing";
  const ct = (input.contentType ?? "").toLowerCase();
  const kind: RawKind =
    purpose === "contract" || input.kind === "document" || ct === "application/pdf" ? "document" : ct.startsWith("video/") ? "video" : ct.startsWith("image/") ? "photo" : (input.kind ?? "video");
  const limits = await rawLimits();
  if (!Number.isSafeInteger(input.size) || input.size <= 0) throw badRequest("EMPTY_FILE", "빈 파일입니다.");
  if (input.size > limits[kind]) throw tooLarge(kind, limits[kind]);
  const storage = getStorage();
  if (storage.supportsDirectUpload) {
    // W5: presigned PUT to NCP Object Storage + POST …/raw/complete (verify magic bytes via ranged GET, then insert the row)
    throw new ApiError(501, "DIRECT_UPLOAD_NOT_IMPLEMENTED", "직접 업로드는 아직 지원하지 않습니다.");
  }
  const qs = new URLSearchParams({ name: cleanOriginalName(input.name, "bin") });
  if (purpose !== "listing") qs.set("purpose", purpose);
  if (input.kind === "document" && purpose === "listing") qs.set("kind", "document");
  return {
    mode: "proxy" as const,
    method: "PUT" as const,
    url: `/api/listings/${encodeURIComponent(listingId)}/raw?${qs.toString()}`,
    headers: { "content-type": input.contentType || "application/octet-stream" },
    kind,
    maxBytes: limits[kind],
    accepted: purpose === "contract" ? RAW_ALLOWED.document : RAW_ALLOWED[kind],
  };
}

/** GET /api/listings/:id/raw[?purpose=listing|contract][&includeDiscarded=1] */
export async function listRawAssets(actor: Actor, listingId: string, q: { purpose?: RawPurpose; includeDiscarded?: boolean } = {}) {
  const l = await loadListingForRaw(actor, listingId, "read");
  const rows = await getDb().rawAsset.findMany({
    where: { listingId, purpose: q.purpose ?? "listing", ...(q.includeDiscarded ? {} : { status: { not: "discarded" } }) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
  const limits = await rawLimits();
  const names = await uploaderNames(rows.map((r) => r.uploadedBy));
  return { listingId, listingNo: l.listingNo, items: rows.map((r) => serializeRawAsset(r, names)), limits, accepted: RAW_ALLOWED };
}

async function loadAsset(actor: Actor, assetId: string, mode: "read" | "write") {
  if (!can(actor.role, "listing:raw")) throw forbidden();
  const a = await getDb().rawAsset.findUnique({ where: { id: assetId }, include: { listing: { select: { id: true, listingNo: true, sec: true, ptype: true, officeId: true, status: true } } } });
  if (!a) throw notFound();
  assertListingAccess(actor, a.listing, mode);
  return a;
}

/**
 * GET /api/raw/:assetId — staff with access to the listing (ADMIN, BROKER own office; never INTERPRETER).
 * Documents (incl. contract copies) are personal data → pii_access_logs row on every download.
 */
export async function authorizeRawDownload(actor: Actor, assetId: string, ip: string) {
  const a = await loadAsset(actor, assetId, "read");
  if (a.status === "discarded") throw new ApiError(410, "RAW_DISCARDED", "삭제된 자료입니다.");
  if (a.status === "archived") throw rawArchivedError(a);
  if (a.kind === "document" || a.purpose === "contract") {
    await logPiiAccess(getDb(), {
      actor, targetType: "raw_asset", targetId: a.id, fields: ["document"], ip,
      purpose: a.purpose === "contract" ? "contract_document_download" : "listing_document_download",
    });
  }
  return a;
}

/** 410 for originals handed over to the operator's PC (원본 보관) */
export function rawArchivedError(a: Pick<RawAsset, "id" | "archivedAt" | "archiveBatchId">) {
  return new ApiError(410, "RAW_ARCHIVED", "원본은 운영자 PC로 보관되었습니다", {
    rawAssetId: a.id, archivedAt: a.archivedAt?.toISOString() ?? null, archiveBatchId: a.archiveBatchId,
  });
}

/** DELETE /api/raw/:assetId — the uploader (with listing access) or ADMIN; only while status = uploaded. */
export async function deleteRawAsset(actor: Actor, assetId: string, ip: string) {
  const a = await loadAsset(actor, assetId, "read");
  if (actor.role !== "ADMIN") {
    assertListingAccess(actor, a.listing, "write");
    if (a.uploadedBy !== actor.id) throw forbidden("올린 사람 또는 운영자만 삭제할 수 있습니다.");
  }
  if (a.status !== "uploaded")
    throw new ApiError(409, "RAW_IN_USE", a.status === "discarded" ? "이미 삭제된 자료입니다." : a.status === "archived" ? "원본은 운영자 PC로 보관되었습니다." : "사용 중인 자료는 삭제할 수 없습니다.", { status: a.status });
  const db = getDb();
  await db.$transaction(async (tx) => {
    const r = await tx.rawAsset.updateMany({ where: { id: assetId, status: "uploaded" }, data: { status: "discarded" } });
    if (r.count !== 1) throw new ApiError(409, "RAW_IN_USE", "다른 요청이 먼저 처리했습니다.");
    const { listing: _l, ...before } = a;
    void _l;
    await writeAudit(tx, { actor, action: "listing.raw.delete", targetType: "listing", targetId: a.listingId, before, after: { id: assetId, status: "discarded" }, ip });
  });
  // a promoted video's media row may still point at the raw original (until transcoded) → refcount first
  await deleteUnreferencedKeys([a.storageKey]);
  return { id: assetId, status: "discarded" as const };
}

const isDefectLevel = (v: unknown): v is DefectLevel => typeof v === "string" && v in DEFECT_LEVELS;

/** Formats browsers can display — HEIC/HEIF are converted to JPEG on promotion. */
const WEB_PHOTO_MIME: readonly string[] = UPLOAD.PHOTO_MIME;
/** media.size_bytes is a 32-bit int; a raw video (≤ 2 GiB) waiting for transcoding is recorded clamped */
const INT_MAX = 2_147_483_647;
/** trimStart bound (seconds) — sanity only; the pipeline clamps it to the clip */
const TRIM_START_MAX_SEC = 6 * 3600;

export interface PromoteBody {
  category?: unknown;
  defectLevel?: unknown;
  noteZh?: unknown;
  noteKo?: unknown;
  noteEn?: unknown;
  /** videos: start (seconds) of the kept window when the clip is longer than media.video.maxSeconds (default 0) */
  trimStart?: unknown;
}

/**
 * POST /api/raw/:assetId/promote {category, defectLevel?, noteZh?, trimStart?} — ADMIN turns a raw original into
 * listing media (category limits apply) and marks the raw asset in_use. The raw original is never modified.
 *  - photo (JPG/PNG/WebP within the photo limit): processed now (≤ 2048 px, 480 px thumb); if processing fails the
 *    copy is kept `uploaded` and the worker retries
 *  - photo HEIC/HEIF or over the photo byte limit: converted now to JPEG ≤ 2048 px (EXIF orientation applied);
 *    422 PHOTO_CONVERT_FAILED when it cannot be decoded
 *  - video: media row `uploaded` pointing at the raw file; the worker transcodes it (720p H.264 + poster). Longer
 *    than media.video.maxSeconds → trimmed to that length starting at `trimStart` (default 0, clamped to the clip)
 *  - documents are never promoted (private)
 */
export async function promoteRawAsset(actor: Actor, assetId: string, body: PromoteBody, ip: string) {
  if (!can(actor.role, "listing:raw:promote")) throw forbidden();
  const a = await loadAsset(actor, assetId, "write");
  if (a.status === "discarded") throw new ApiError(410, "RAW_DISCARDED", "삭제된 자료입니다.");
  if (a.status === "archived") throw rawArchivedError(a);
  if (a.status === "in_use") throw new ApiError(409, "RAW_ALREADY_IN_USE", "이미 매물 사진·영상으로 사용 중입니다.", { promotedMediaId: a.promotedMediaId });
  if ((a.kind !== "photo" && a.kind !== "video") || a.purpose !== "listing") throw new ApiError(409, "NOT_PROMOTABLE", "서류는 매물 사진으로 쓸 수 없습니다(비공개).");
  const kind = a.kind;
  const category = body.category;
  if (!isMediaCategory(category)) throw badRequest("CATEGORY_REQUIRED", kind === "video" ? "영상 분류가 올바르지 않습니다." : "사진 분류가 올바르지 않습니다.");
  let trimStartSec = 0;
  if (body.trimStart !== undefined && body.trimStart !== null) {
    if (kind !== "video") throw badRequest("VALIDATION", "trimStart는 동영상에만 쓸 수 있습니다.");
    if (typeof body.trimStart !== "number" || !Number.isFinite(body.trimStart) || body.trimStart < 0 || body.trimStart > TRIM_START_MAX_SEC)
      throw badRequest("VALIDATION", "자르기 시작 위치(trimStart, 초)가 올바르지 않습니다.");
    trimStartSec = Math.round(body.trimStart * 1000) / 1000;
  }
  let defectLevel: DefectLevel | null = null;
  const notes: DefectNotes = { noteZh: null, noteKo: null, noteEn: null };
  if (category === "defects") {
    if (body.defectLevel !== undefined && !isDefectLevel(body.defectLevel)) throw badRequest("VALIDATION", "하자 정도가 올바르지 않습니다.");
    defectLevel = isDefectLevel(body.defectLevel) ? body.defectLevel : "minor";
    for (const k of DEFECT_NOTE_KEYS) {
      const v = body[k];
      if (v !== undefined && v !== null && typeof v !== "string") throw badRequest("VALIDATION", "설명이 올바르지 않습니다.");
      notes[k] = typeof v === "string" ? cleanNote(v) : null;
    }
  }
  const db = getDb();
  checkMediaSlot(a.listing, category, kind, await db.media.count({ where: { listingId: a.listingId, category } }));

  const storage = getStorage();
  if (!(await storage.stat(a.storageKey))) throw new ApiError(410, "RAW_FILE_MISSING", "원본 파일을 찾을 수 없습니다.");
  const mediaId = "m" + randomBytes(10).toString("hex");
  const prefix = `listings/${a.listingId}`;
  const newKeys: string[] = [];
  let fields: { storageKey: string; mime: string; sizeBytes: number; processStatus: "uploaded" | "ready"; thumbKey?: string; width?: number; height?: number };
  if (kind === "video") {
    // no copy of a (≤ 2 GiB) original: the row points at the raw file until the worker stores the transcoded clip.
    // Media deletion never removes raw/… keys (mediaFileKeys).
    fields = { storageKey: a.storageKey, mime: a.mime, sizeBytes: Math.min(Number(a.sizeBytes), INT_MAX), processStatus: "uploaded" };
  } else {
    const mustConvert = !WEB_PHOTO_MIME.includes(a.mime) || Number(a.sizeBytes) > UPLOAD.PHOTO_MAX_BYTES;
    const dir = await mediaWorkDir();
    try {
      const ext = a.storageKey.slice(a.storageKey.lastIndexOf(".") + 1);
      const file = path.join(dir, `in.${ext}`);
      const src = await storage.get(a.storageKey);
      if (!src) throw new ApiError(410, "RAW_FILE_MISSING", "원본 파일을 찾을 수 없습니다.");
      await pipeline(Readable.fromWeb(src.stream as unknown as NodeWebReadableStream<Uint8Array>), createWriteStream(file));
      let processed: Awaited<ReturnType<typeof storeProcessedPhoto>> | null = null;
      try {
        processed = await storeProcessedPhoto(storage, { file, mime: a.mime, prefix, mediaId, forceReencode: mustConvert }, dir);
      } catch (e) {
        if (mustConvert)
          throw new ApiError(422, "PHOTO_CONVERT_FAILED", a.mime.startsWith("image/hei") ? "HEIC 사진을 변환하지 못했습니다. JPG로 바꿔 다시 올려 주세요." : "사진을 변환·축소하지 못했습니다.", {
            mime: a.mime, sizeBytes: Number(a.sizeBytes), reason: e instanceof Error ? e.message.slice(0, 300) : String(e),
          });
        console.warn(`[raw] photo processing deferred to worker (${mediaId}):`, e instanceof Error ? e.message.slice(0, 300) : e);
      }
      if (processed) newKeys.push(...processed.keys);
      if (processed?.fields.storageKey) {
        // converted / downscaled copy is served; raw original untouched
        fields = { ...processed.fields, storageKey: processed.fields.storageKey, mime: processed.fields.mime!, sizeBytes: processed.fields.sizeBytes! };
      } else {
        // web photo served as-is → copy of the original (the raw file stays a separate, private object)
        const copyKey = `${prefix}/${mediaId}.${ext}`;
        await storage.putStream(copyKey, Readable.toWeb(createReadStream(file)) as unknown as ReadableStream<Uint8Array>, a.mime);
        newKeys.push(copyKey);
        fields = { storageKey: copyKey, mime: a.mime, sizeBytes: Number(a.sizeBytes), processStatus: "uploaded", ...(processed?.fields ?? {}) };
      }
    } catch (e) {
      for (const k of newKeys) await storage.delete(k).catch(() => {});
      throw e;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
  try {
    await db.$transaction(
      async (tx) => {
        // re-check the slot inside the transaction (parallel promotes into the same category)
        checkMediaSlot(a.listing, category, kind, await tx.media.count({ where: { listingId: a.listingId, category } }));
        const r = await tx.rawAsset.updateMany({ where: { id: a.id, status: "uploaded" }, data: { status: "in_use", promotedMediaId: mediaId } });
        if (r.count !== 1) throw new ApiError(409, "RAW_ALREADY_IN_USE", "다른 요청이 먼저 처리했습니다.");
        const last = await tx.media.findFirst({ where: { listingId: a.listingId, category }, orderBy: { sort: "desc" }, select: { sort: true } });
        const m = await tx.media.create({
          data: {
            id: mediaId, listingId: a.listingId, ownerType: "LISTING", ownerId: a.listingId, category, kind, ...fields,
            defectLevel, ...notes, sort: (last?.sort ?? -1) + 1, uploadedBy: actor.id,
          },
        });
        // video: trimming an over-long clip is accepted by promoting it; the window start is read by the worker
        if (kind === "video") await requestMediaProcessing(tx, actor, mediaId, { trimStartSec, source: `raw:${a.id}` }, ip);
        await writeAudit(tx, { actor, action: "listing.raw.promote", targetType: "listing", targetId: a.listingId, before: { rawAssetId: a.id, status: a.status }, after: { rawAssetId: a.id, status: "in_use", media: m, ...(kind === "video" ? { trimStartSec } : {}) }, ip });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (e) {
    for (const k of newKeys) await storage.delete(k).catch(() => {});
    throw e;
  }
  const updated = await db.rawAsset.findUniqueOrThrow({ where: { id: a.id } });
  return {
    asset: serializeRawAsset(updated, await uploaderNames([updated.uploadedBy])),
    mediaId,
    /** "uploaded" = queued for the worker (videos; photos whose processing failed), "ready" = served now */
    processStatus: fields.processStatus,
    listing: await getListing(actor, a.listingId),
  };
}
