/**
 * 원본 보관 (/admin/archive, ADMIN only): raw ORIGINALS of listings (자료 올리기) are exported to the operator's PC as a
 * ZIP and then removed from storage. Processed customer media (media rows: transcoded videos, promoted photo copies,
 * thumbnails) always stay on the server. No automatic deletion: every purge is an explicit, confirmed batch.
 *
 *  1. eligibility — raw_assets with purpose=listing, kind photo/video (documents incl. 계약서 사본 are personal data and
 *     stay on the server; 我要卖 photos are a different table), status uploaded / in_use, uploaded ≥ raw.archive.minAgeDays
 *     ago, and either
 *       - promoted: the promoted media row is `ready` and serves its own file (transcoded video / photo copy), or
 *       - unused: never promoted (status uploaded) or its promoted media row was deleted.
 *     Raws whose storage key is still referenced by ANY media row (e.g. a promoted video waiting for the worker, or an
 *     imported copy) are never eligible.
 *  2. batch — POST …/batches fixes the asset set and the path of every file inside the ZIP
 *     (`<listingNo>_<propertyNo>/<media category | raw>/<originalName>`) + manifest.csv.
 *  3. download — the ZIP is streamed (yazl, stored entries, no buffering). Every file's sha256 is re-checked while
 *     streaming (mismatch → the download is aborted). The ZIP's own sha256 / size are recorded only when the whole ZIP
 *     was produced (downloadCompletedAt).
 *  4. confirm — the operator types the batch code (shown after the download, also in the ZIP name / manifest) and ticks
 *     "PC에 저장된 것을 확인했습니다" within raw.archive.purgeWindowDays of the last completed download; once per batch.
 *     Rows → status archived (archivedAt, archiveBatchId, statusBeforeArchive); files removed reference-safely
 *     (src/server/media/refs.ts). GET /api/raw/:id of an archived original → 410 RAW_ARCHIVED.
 *  5. re-import — uploading the same bytes (sha256) on the same listing revives the archived row (raw/service.ts).
 */
import { createHash, randomInt } from "node:crypto";
import { Readable, Transform } from "node:stream";
import type { ReadableStream as NodeWebReadableStream } from "node:stream/web";
import { ZipFile } from "yazl";
import { writeAudit } from "../audit";
import { ApiError, badRequest, forbidden, notFound } from "../errors";
import { getDb, Prisma, type Db, type Tx } from "../db";
import { can } from "../rbac/permissions";
import type { Actor } from "../rbac/ownership";
import { getSetting } from "../settings";
import { getStorage } from "../storage";
import { deleteUnreferencedKeys } from "../media/refs";
import { kstDateOf } from "../settlement/months";
import { propertyDisplay } from "@/lib/property-key";
import { uploaderNames } from "./service";

const DAY_MS = 86_400_000;
const KST_OFFSET_MS = 9 * 3_600_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** batch code alphabet (no 0/O, 1/I/L) */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const MAX_LISTINGS_PER_BATCH = 500;
const MANIFEST_NAME = "manifest.csv";

type DbLike = Db | Tx;

function assertAdmin(actor: Actor) {
  if (!can(actor.role, "archive:manage")) throw forbidden();
}

export interface ArchiveFilter {
  /** restrict to these listings (ids) */
  listingIds?: string[];
  /** listing number (exact, case-insensitive) or id */
  listing?: string | null;
  /** upload date range, KST calendar dates YYYY-MM-DD (inclusive) */
  from?: string | null;
  to?: string | null;
}

function kstStart(date: string, field: string): Date {
  if (!DATE_RE.test(date)) throw badRequest("VALIDATION", `${field} 날짜 형식은 YYYY-MM-DD 입니다.`);
  const d = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) throw badRequest("VALIDATION", `${field} 날짜가 올바르지 않습니다.`);
  return new Date(d.getTime() - KST_OFFSET_MS);
}

const assetInclude = {
  listing: {
    select: {
      id: true, listingNo: true, addr: true,
      property: { select: { propertyNo: true, sido: true, sigungu: true, addrBase: true, buildingName: true, dong: true, ho: true } },
    },
  },
} satisfies Prisma.RawAssetInclude;
type AssetRow = Prisma.RawAssetGetPayload<{ include: typeof assetInclude }>;

export interface EligibleAsset {
  asset: AssetRow;
  /** folder inside the ZIP: media category of the promoted media, or "raw" */
  category: string;
  /** "promoted" (served media is ready) | "unused" */
  reason: "promoted" | "unused";
}

/**
 * Raw originals that may be exported + removed now (see the file header). `ids` narrows to specific raw assets
 * (purge re-check). Read-only.
 */
export async function findEligible(db: DbLike, filter: ArchiveFilter & { ids?: string[] } = {}, now = new Date()): Promise<EligibleAsset[]> {
  const minAgeDays = await getSetting(db, "raw.archive.minAgeDays");
  const cutoff = new Date(now.getTime() - minAgeDays * DAY_MS);
  const createdAt: Prisma.DateTimeFilter = { lte: cutoff };
  if (filter.from) createdAt.gte = kstStart(filter.from, "시작일");
  if (filter.to) createdAt.lt = new Date(kstStart(filter.to, "종료일").getTime() + DAY_MS);
  const listingWhere: Prisma.ListingWhereInput | undefined = filter.listing?.trim()
    ? { OR: [{ id: filter.listing.trim() }, { listingNo: { equals: filter.listing.trim(), mode: "insensitive" } }] }
    : undefined;
  const rows = await db.rawAsset.findMany({
    where: {
      purpose: "listing",
      kind: { in: ["photo", "video"] },
      status: { in: ["uploaded", "in_use"] },
      createdAt,
      ...(filter.ids ? { id: { in: filter.ids } } : {}),
      ...(filter.listingIds ? { listingId: { in: filter.listingIds } } : {}),
      ...(listingWhere ? { listing: listingWhere } : {}),
    },
    include: assetInclude,
    orderBy: [{ listingId: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
  if (!rows.length) return [];
  const promotedIds = rows.map((r) => r.promotedMediaId).filter((x): x is string => !!x);
  const media = promotedIds.length
    ? await db.media.findMany({ where: { id: { in: promotedIds } }, select: { id: true, category: true, processStatus: true, storageKey: true, thumbKey: true } })
    : [];
  const byId = new Map(media.map((m) => [m.id, m]));
  // any media row (any listing / owner) still serving or processing from the raw file → keep it
  const keys = rows.map((r) => r.storageKey);
  const refs = await db.media.findMany({ where: { OR: [{ storageKey: { in: keys } }, { thumbKey: { in: keys } }] }, select: { storageKey: true, thumbKey: true } });
  const referenced = new Set<string>();
  for (const m of refs) {
    referenced.add(m.storageKey);
    if (m.thumbKey) referenced.add(m.thumbKey);
  }
  const out: EligibleAsset[] = [];
  for (const a of rows) {
    if (referenced.has(a.storageKey)) continue;
    const m = a.promotedMediaId ? byId.get(a.promotedMediaId) : undefined;
    if (a.status === "in_use" && m) {
      if (m.processStatus !== "ready") continue;
      out.push({ asset: a, category: m.category, reason: "promoted" });
    } else {
      out.push({ asset: a, category: "raw", reason: "unused" });
    }
  }
  return out;
}

function addressOf(l: AssetRow["listing"]): string {
  return l.property ? propertyDisplay(l.property) : (l.addr ?? "").trim();
}

/** GET /api/admin/archive — eligible originals grouped by listing + totals + recent batches */
export async function archiveOverview(actor: Actor, filter: ArchiveFilter, now = new Date()) {
  assertAdmin(actor);
  const db = getDb();
  const eligible = await findEligible(db, filter, now);
  const groups = new Map<string, {
    listingId: string; listingNo: string; propertyNo: string | null; address: string;
    count: number; bytes: number; photos: number; videos: number; promoted: number; unused: number; oldest: string; newest: string;
  }>();
  let bytes = BigInt(0);
  for (const e of eligible) {
    const a = e.asset;
    bytes += a.sizeBytes;
    let g = groups.get(a.listingId);
    if (!g) {
      g = {
        listingId: a.listingId, listingNo: a.listing.listingNo, propertyNo: a.listing.property?.propertyNo ?? null, address: addressOf(a.listing),
        count: 0, bytes: 0, photos: 0, videos: 0, promoted: 0, unused: 0, oldest: a.createdAt.toISOString(), newest: a.createdAt.toISOString(),
      };
      groups.set(a.listingId, g);
    }
    g.count++;
    g.bytes += Number(a.sizeBytes);
    if (a.kind === "video") g.videos++;
    else g.photos++;
    if (e.reason === "promoted") g.promoted++;
    else g.unused++;
    const iso = a.createdAt.toISOString();
    if (iso < g.oldest) g.oldest = iso;
    if (iso > g.newest) g.newest = iso;
  }
  const settings = await archiveSettings(db);
  const batches = await db.rawArchiveBatch.findMany({ orderBy: { createdAt: "desc" }, take: 20 });
  return {
    settings,
    totals: { count: eligible.length, bytes: Number(bytes), listings: groups.size },
    listings: [...groups.values()].sort((x, y) => x.listingNo.localeCompare(y.listingNo)),
    batches: batches.map((b) => serializeBatch(b, settings.purgeWindowDays, now)),
  };
}

/** Admin dashboard hint: how much could be archived now (no deletion). */
export async function archivableSummary(actor: Actor, now = new Date()) {
  assertAdmin(actor);
  const eligible = await findEligible(getDb(), {}, now);
  let bytes = BigInt(0);
  for (const e of eligible) bytes += e.asset.sizeBytes;
  return { count: eligible.length, bytes: Number(bytes), listings: new Set(eligible.map((e) => e.asset.listingId)).size };
}

async function archiveSettings(db: DbLike) {
  return { minAgeDays: await getSetting(db, "raw.archive.minAgeDays"), purgeWindowDays: await getSetting(db, "raw.archive.purgeWindowDays") };
}

type BatchRow = Prisma.RawArchiveBatchGetPayload<object>;

export type BatchState = "ready" | "downloaded" | "expired" | "purged";

export function batchState(b: Pick<BatchRow, "purgedAt" | "downloadCompletedAt">, purgeWindowDays: number, now = new Date()): { state: BatchState; purgeDeadline: Date | null } {
  if (b.purgedAt) return { state: "purged", purgeDeadline: null };
  if (!b.downloadCompletedAt) return { state: "ready", purgeDeadline: null };
  const deadline = new Date(b.downloadCompletedAt.getTime() + purgeWindowDays * DAY_MS);
  return { state: now.getTime() > deadline.getTime() ? "expired" : "downloaded", purgeDeadline: deadline };
}

export function serializeBatch(b: BatchRow, purgeWindowDays: number, now = new Date()) {
  const s = batchState(b, purgeWindowDays, now);
  return {
    id: b.id,
    /** shown only after a completed download (the operator types it to confirm the purge) */
    code: b.downloadCompletedAt ? b.code : null,
    state: s.state,
    purgeDeadline: s.purgeDeadline?.toISOString() ?? null,
    selection: b.selection,
    fileCount: b.fileCount,
    totalBytes: Number(b.totalBytes),
    zipSha256: b.zipSha256,
    zipBytes: b.zipBytes === null ? null : Number(b.zipBytes),
    downloadCount: b.downloadCount,
    downloadCompletedAt: b.downloadCompletedAt?.toISOString() ?? null,
    purgedAt: b.purgedAt?.toISOString() ?? null,
    purgeResult: b.purgeResult,
    createdAt: b.createdAt.toISOString(),
    zipUrl: `/api/admin/archive/batches/${b.id}/zip`,
  };
}

/** one path segment inside the ZIP (Windows-safe) */
export function zipSegment(s: string, fallback: string): string {
  let n = s.normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, "").replace(/[\\/:*?"<>|]/g, "_").trim();
  n = n.replace(/^[.\s]+|[.\s]+$/g, "");
  if (n.length > 150) {
    const dot = n.lastIndexOf(".");
    const ext = dot > 0 && n.length - dot <= 10 ? n.slice(dot) : "";
    n = n.slice(0, 150 - ext.length) + ext;
  }
  return n || fallback;
}

/** `<listingNo>_<propertyNo>/<category|raw>/<originalName>` — unique within the batch ("name (2).jpg") */
export function planZipPaths(items: { listingNo: string; propertyNo: string | null; category: string; originalName: string; id: string }[]): string[] {
  const used = new Set<string>([MANIFEST_NAME.toLowerCase()]);
  return items.map((it) => {
    const folder = zipSegment(it.propertyNo ? `${it.listingNo}_${it.propertyNo}` : it.listingNo, "listing");
    const dir = `${folder}/${zipSegment(it.category, "raw")}`;
    const name = zipSegment(it.originalName, `${it.id}.bin`);
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    let p = `${dir}/${name}`;
    for (let i = 2; used.has(p.toLowerCase()); i++) p = `${dir}/${stem} (${i})${ext}`;
    used.add(p.toLowerCase());
    return p;
  });
}

function newCode(): string {
  let s = "";
  for (let i = 0; i < 8; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/** user-typed code → stored form ("abcd efgh" / "ABCDEFGH" → "ABCD-EFGH") */
export function normalizeCode(input: string): string {
  const s = input.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return s.length === 8 ? `${s.slice(0, 4)}-${s.slice(4)}` : s;
}

export interface CreateBatchInput {
  /** every eligible original (respecting from / to) */
  all?: boolean;
  listingIds?: string[];
  from?: string | null;
  to?: string | null;
}

/** POST /api/admin/archive/batches — fixes the set of originals of one ZIP (chunk by listing to keep ZIPs small). */
export async function createArchiveBatch(actor: Actor, input: CreateBatchInput, ip: string, now = new Date()) {
  assertAdmin(actor);
  const listingIds = input.listingIds?.length ? [...new Set(input.listingIds)] : undefined;
  if (!input.all && !listingIds) throw badRequest("VALIDATION", "보관할 매물을 고르거나 '전체'를 선택하세요.");
  if (listingIds && listingIds.length > MAX_LISTINGS_PER_BATCH) throw badRequest("VALIDATION", `한 번에 매물 ${MAX_LISTINGS_PER_BATCH}개까지 고를 수 있습니다.`);
  const db = getDb();
  const filter: ArchiveFilter = { listingIds: input.all ? undefined : listingIds, from: input.from ?? null, to: input.to ?? null };
  const eligible = await findEligible(db, filter, now);
  // the file must still be in storage (an original lost earlier cannot be handed over)
  const storage = getStorage();
  const present: EligibleAsset[] = [];
  const missing: string[] = [];
  for (const e of eligible) {
    const st = await storage.stat(e.asset.storageKey);
    if (st && st.size === Number(e.asset.sizeBytes)) present.push(e);
    else missing.push(e.asset.id);
  }
  if (!present.length) throw new ApiError(409, "NOTHING_TO_ARCHIVE", "보관할 수 있는 원본이 없습니다.", { missingFiles: missing.length });
  const paths = planZipPaths(present.map((e) => ({
    id: e.asset.id, listingNo: e.asset.listing.listingNo, propertyNo: e.asset.listing.property?.propertyNo ?? null, category: e.category, originalName: e.asset.originalName,
  })));
  let total = BigInt(0);
  for (const e of present) total += e.asset.sizeBytes;
  const selection = { all: !!input.all, listingIds: input.all ? null : listingIds, from: input.from ?? null, to: input.to ?? null };
  for (let attempt = 0; ; attempt++) {
    try {
      const b = await db.$transaction(async (tx) => {
        const b = await tx.rawArchiveBatch.create({
          data: { code: newCode(), createdBy: actor.id, selection, fileCount: present.length, totalBytes: total, createdAt: now },
        });
        await tx.rawArchiveItem.createMany({
          data: present.map((e, i) => ({ batchId: b.id, rawAssetId: e.asset.id, zipPath: paths[i]!, sha256: e.asset.sha256, sizeBytes: e.asset.sizeBytes, storageKey: e.asset.storageKey, sort: i })),
        });
        await writeAudit(tx, {
          actor, action: "raw.archive.batch.create", targetType: "raw_archive_batch", targetId: b.id,
          after: { selection, fileCount: present.length, totalBytes: total, rawAssetIds: present.map((e) => e.asset.id), missingFiles: missing }, ip,
        });
        return b;
      });
      const { purgeWindowDays } = await archiveSettings(db);
      return { batch: serializeBatch(b, purgeWindowDays, now), missingFiles: missing.length };
    } catch (e) {
      // batch code collision (unique) → new code
      if (attempt < 3 && e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") continue;
      throw e;
    }
  }
}

/** GET /api/admin/archive/batches/:id */
export async function getArchiveBatch(actor: Actor, batchId: string, now = new Date()) {
  assertAdmin(actor);
  const db = getDb();
  const b = await db.rawArchiveBatch.findUnique({ where: { id: batchId } });
  if (!b) throw notFound();
  const { purgeWindowDays } = await archiveSettings(db);
  return serializeBatch(b, purgeWindowDays, now);
}

/** CSV cell: quoted; formula-looking values are prefixed with ' (spreadsheet injection) */
function csvCell(v: string | number): string {
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export const MANIFEST_COLUMNS = ["batchCode", "listingNo", "propertyNo", "address", "zipPath", "originalName", "sha256", "size", "uploadedAt", "uploader", "category", "rawAssetId"] as const;

export interface ZipDownload {
  filename: string;
  /** exact ZIP size (all entries stored, sizes known) */
  size: number | null;
  stream: ReadableStream<Uint8Array>;
}

/**
 * POST /api/admin/archive/batches/:id/zip — streams the batch ZIP. Records zipSha256 / zipBytes / downloadCompletedAt
 * only after the last byte was produced; a broken download leaves the batch unconfirmable.
 */
export async function streamArchiveZip(actor: Actor, batchId: string, ip: string): Promise<ZipDownload> {
  assertAdmin(actor);
  const db = getDb();
  const b = await db.rawArchiveBatch.findUnique({
    where: { id: batchId },
    include: { items: { orderBy: { sort: "asc" }, include: { rawAsset: { include: assetInclude } } } },
  });
  if (!b) throw notFound();
  if (b.purgedAt) throw new ApiError(410, "BATCH_PURGED", "이미 서버에서 삭제 확정된 묶음입니다. 원본은 운영자 PC에 있습니다.");
  const stale = b.items.filter((it) => !["uploaded", "in_use"].includes(it.rawAsset.status) || it.rawAsset.storageKey !== it.storageKey || it.rawAsset.sha256 !== it.sha256);
  if (stale.length) throw new ApiError(409, "BATCH_STALE", "묶음을 만든 뒤 바뀐 원본이 있습니다. 새로 묶어 내려받으세요.", { rawAssetIds: stale.map((s) => s.rawAssetId) });

  const names = await uploaderNames(b.items.map((it) => it.rawAsset.uploadedBy));
  const lines = [MANIFEST_COLUMNS.join(",")];
  for (const it of b.items) {
    const a = it.rawAsset;
    lines.push([
      b.code, a.listing.listingNo, a.listing.property?.propertyNo ?? "", addressOf(a.listing), it.zipPath, a.originalName, it.sha256, Number(it.sizeBytes),
      a.createdAt.toISOString(), names.get(a.uploadedBy) ?? "", it.zipPath.split("/")[1] ?? "raw", a.id,
    ].map(csvCell).join(","));
  }
  // UTF-8 BOM: Excel opens Korean text correctly
  const manifest = Buffer.from("﻿" + lines.join("\r\n") + "\r\n", "utf8");

  const storage = getStorage();
  const zip = new ZipFile();
  let failed: Error | null = null;
  let current: Readable | null = null;
  let onFail: (e: Error) => void = () => {};
  const fail = (e: Error) => {
    if (failed) return;
    failed = e;
    current?.destroy();
    onFail(e);
  };
  zip.on("error", (e: Error) => fail(e));
  // deterministic output for the same batch (fixed timestamps) → the same sha256 on every re-download
  zip.addBuffer(manifest, MANIFEST_NAME, { compress: false, mtime: b.createdAt });
  for (const it of b.items) {
    const size = Number(it.sizeBytes);
    zip.addReadStreamLazy(it.zipPath, { size, compress: false, mtime: it.rawAsset.createdAt }, (cb) => {
      storage.get(it.storageKey).then(
        (obj) => {
          if (!obj) {
            const e = new ApiError(410, "RAW_FILE_MISSING", `원본 파일을 찾을 수 없습니다: ${it.zipPath}`);
            fail(e);
            return cb(e, new Readable({ read() {} }));
          }
          const h = createHash("sha256");
          let n = 0;
          const verify = new Transform({
            transform(chunk: Buffer, _enc, done) {
              h.update(chunk);
              n += chunk.length;
              done(null, chunk);
            },
            flush(done) {
              const got = h.digest("hex");
              if (n !== size || got !== it.sha256) done(new Error(`원본 파일이 기록과 다릅니다 (sha256/크기 불일치): ${it.zipPath}`));
              else done();
            },
          });
          const src = Readable.fromWeb(obj.stream as unknown as NodeWebReadableStream<Uint8Array>);
          src.on("error", (e) => fail(e));
          verify.on("error", (e) => fail(e));
          current = src;
          cb(null, src.pipe(verify));
        },
        (e: unknown) => {
          const err = e instanceof Error ? e : new Error(String(e));
          fail(err);
          cb(err, new Readable({ read() {} }));
        },
      );
    });
  }
  let size: number | null = null;
  // stored entries with known sizes → yazl can compute the exact ZIP size up front (Content-Length)
  (zip.end as (o: { forceZip64Format: boolean; comment: string }, cb: (total: number) => void) => void).call(zip, { forceZip64Format: false, comment: "" }, (total) => {
    size = total >= 0 ? total : null;
  });

  const out = zip.outputStream as Readable;
  const zipHash = createHash("sha256");
  let produced = 0;
  const iter = out[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      onFail = (e) => {
        console.error(`[archive] ZIP ${b.id} aborted:`, e.message);
        try {
          controller.error(e);
        } catch {
          /* already closed */
        }
        out.destroy();
      };
    },
    async pull(controller) {
      if (failed) return;
      let r: IteratorResult<Buffer>;
      try {
        r = await iter.next();
      } catch (e) {
        fail(e instanceof Error ? e : new Error(String(e)));
        return;
      }
      if (failed) return;
      if (!r.done) {
        zipHash.update(r.value);
        produced += r.value.length;
        controller.enqueue(new Uint8Array(r.value.buffer, r.value.byteOffset, r.value.byteLength));
        return;
      }
      // whole ZIP produced → record it (before the last byte reaches the client, so a confirm can never precede it)
      const sha = zipHash.digest("hex");
      try {
        await db.$transaction(async (tx) => {
          await tx.rawArchiveBatch.update({
            where: { id: b.id },
            data: { zipSha256: sha, zipBytes: BigInt(produced), downloadCount: { increment: 1 }, downloadCompletedAt: new Date() },
          });
          await writeAudit(tx, { actor, action: "raw.archive.download", targetType: "raw_archive_batch", targetId: b.id, after: { zipSha256: sha, zipBytes: produced, fileCount: b.fileCount, code: b.code }, ip });
        });
      } catch (e) {
        fail(e instanceof Error ? e : new Error(String(e)));
        return;
      }
      controller.close();
    },
    cancel() {
      fail(new Error("client cancelled"));
    },
  });
  return { filename: `m15-raw-${b.code}-${kstDateOf(b.createdAt).replace(/-/g, "")}.zip`, size, stream };
}

export interface ConfirmInput {
  batchId: string;
  code: string;
  /** "PC에 저장된 것을 확인했습니다" */
  saved: boolean;
}

/**
 * POST /api/admin/archive/confirm — after the operator saved the ZIP: originals → archived, files removed from storage
 * (reference-safe). Once per batch, within raw.archive.purgeWindowDays of the last completed download.
 */
export async function confirmArchivePurge(actor: Actor, input: ConfirmInput, ip: string, now = new Date()) {
  assertAdmin(actor);
  if (input.saved !== true) throw badRequest("SAVE_NOT_CONFIRMED", "'PC에 저장된 것을 확인했습니다'에 체크하세요.");
  const db = getDb();
  const b = await db.rawArchiveBatch.findUnique({ where: { id: input.batchId }, include: { items: { orderBy: { sort: "asc" } } } });
  if (!b) throw notFound();
  const { purgeWindowDays } = await archiveSettings(db);
  const st = batchState(b, purgeWindowDays, now);
  if (st.state === "purged") throw new ApiError(409, "BATCH_ALREADY_PURGED", "이미 삭제 확정된 묶음입니다.");
  if (st.state === "ready") throw new ApiError(409, "BATCH_NOT_DOWNLOADED", "먼저 ZIP 파일을 끝까지 내려받으세요.");
  if (st.state === "expired")
    throw new ApiError(409, "BATCH_EXPIRED", `내려받은 지 ${purgeWindowDays}일이 지나 삭제 확정할 수 없습니다. 새로 묶어 다시 내려받으세요.`, { purgeDeadline: st.purgeDeadline?.toISOString() });
  if (normalizeCode(input.code ?? "") !== b.code) throw badRequest("CODE_MISMATCH", "묶음 코드가 맞지 않습니다. 내려받은 뒤 표시된 코드를 입력하세요.");

  const result = await db.$transaction(
    async (tx) => {
      const claimed = await tx.rawArchiveBatch.updateMany({ where: { id: b.id, purgedAt: null }, data: { purgedAt: now, purgedBy: actor.id } });
      if (claimed.count !== 1) throw new ApiError(409, "BATCH_ALREADY_PURGED", "이미 삭제 확정된 묶음입니다.");
      // re-check: still eligible now (not promoted into processing media meanwhile, not discarded, same file)
      const still = await findEligible(tx, { ids: b.items.map((it) => it.rawAssetId) }, now);
      const ok = new Map(still.map((e) => [e.asset.id, e.asset]));
      const archived: { id: string; storageKey: string }[] = [];
      const skipped: string[] = [];
      for (const it of b.items) {
        const a = ok.get(it.rawAssetId);
        if (!a || a.storageKey !== it.storageKey || a.sha256 !== it.sha256) {
          skipped.push(it.rawAssetId);
          continue;
        }
        const r = await tx.rawAsset.updateMany({
          where: { id: a.id, status: a.status, storageKey: a.storageKey },
          data: { status: "archived", archivedAt: now, archiveBatchId: b.id, statusBeforeArchive: a.status },
        });
        if (r.count === 1) archived.push({ id: a.id, storageKey: a.storageKey });
        else skipped.push(it.rawAssetId);
      }
      await writeAudit(tx, {
        actor, action: "raw.archive.purge", targetType: "raw_archive_batch", targetId: b.id,
        before: { zipSha256: b.zipSha256, zipBytes: b.zipBytes, downloadCompletedAt: b.downloadCompletedAt },
        after: { archived: archived.map((x) => x.id), skipped, code: b.code }, ip,
      });
      return { archived, skipped };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
  // after commit: remove the files nobody references any more (media rows keep theirs)
  const del = await deleteUnreferencedKeys(result.archived.map((x) => x.storageKey));
  const purgeResult = { archived: result.archived.length, skipped: result.skipped, deletedKeys: del.deleted.length, keptKeys: del.kept };
  const updated = await db.rawArchiveBatch.update({ where: { id: b.id }, data: { purgeResult } });
  return { batch: serializeBatch(updated, purgeWindowDays, now), ...purgeResult };
}
