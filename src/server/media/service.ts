import { randomBytes } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { writeAudit } from "../audit";
import { ApiError, badRequest, notFound } from "../errors";
import { getDb, type Media, type Tx } from "../db";
import { importReviewAfterBrokerEdit } from "../listings/import";
import { UPLOAD } from "../config";
import { canEditGroup } from "../rbac/fields";
import { assertListingAccess, canAccessListing, type Actor } from "../rbac/ownership";
import { forbidden } from "../errors";
import { getSetting } from "../settings";
import { getStorage } from "../storage";
import { mediaFileKeys } from "./keys";
import { deleteUnreferencedKeys } from "./refs";
import { mediaWorkDir, storeProcessedPhoto } from "./pipeline";
import { probeBuffer } from "./probe";
import { checkMediaSlot, checkSize, checkVideoDuration, cleanNote, DEFECT_NOTE_KEYS, isMediaCategory, isPublicMedia, type DefectNotes } from "./rules";
import { sniff } from "./sniff";
import { DEFECT_LEVELS, type DefectLevel } from "@/lib/listing-fields";
import { getListing } from "../listings/service";

function assertMediaEditor(actor: Actor) {
  if (!canEditGroup(actor.role, "media")) throw forbidden("사진·영상은 운영자·중개사만 수정할 수 있습니다.");
}

async function loadListingForMedia(actor: Actor, listingId: string) {
  const l = await getDb().listing.findUnique({
    where: { id: listingId },
    select: { id: true, sec: true, ptype: true, officeId: true, status: true, importReview: true, importedParts: true },
  });
  assertListingAccess(actor, l, "write");
  return l!;
}

type MediaListing = Awaited<ReturnType<typeof loadListingForMedia>>;

/** a BROKER media change on a listing whose imported media were already reviewed → review again */
async function reopenImportReview(tx: Tx, actor: Actor, l: MediaListing) {
  const back = importReviewAfterBrokerEdit(actor, l, "media");
  if (back.importReview) await tx.listing.update({ where: { id: l.id }, data: back });
}

const isDefectLevel = (v: unknown): v is DefectLevel => typeof v === "string" && v in DEFECT_LEVELS;

export async function uploadListingMedia(actor: Actor, listingId: string, form: FormData, ip: string) {
  assertMediaEditor(actor);
  const l = await loadListingForMedia(actor, listingId);
  const file = form.get("file");
  if (!(file instanceof File)) throw badRequest("FILE_REQUIRED", "파일을 선택하세요.");
  const category = form.get("category");
  if (!isMediaCategory(category)) throw badRequest("CATEGORY_REQUIRED", "사진·영상 분류가 올바르지 않습니다.");
  const buf = new Uint8Array(await file.arrayBuffer());
  const s = sniff(buf);
  if (!s) throw new ApiError(415, "UNSUPPORTED_TYPE", "지원하지 않는 파일 형식입니다 (사진: JPG·PNG·WebP, 동영상: MP4·MOV·WebM).");
  const allowed: readonly string[] = s.kind === "video" ? UPLOAD.VIDEO_MIME : UPLOAD.PHOTO_MIME;
  if (!allowed.includes(s.mime)) throw new ApiError(415, "UNSUPPORTED_TYPE", "지원하지 않는 파일 형식입니다.");
  checkSize(s.kind, buf.byteLength);

  const db = getDb();
  const existing = await db.media.count({ where: { listingId, category } });
  checkMediaSlot(l, category, s.kind, existing);

  const probe = await probeBuffer(buf, s.ext);
  let duration: number | null = probe?.durationSec ?? null;
  if (duration === null && s.kind === "video") {
    const claimed = Number(form.get("durationSec"));
    if (Number.isFinite(claimed) && claimed > 0) duration = claimed;
  }
  let flag: string | null = null;
  if (s.kind === "video") {
    const maxSeconds = await getSetting(db, "media.video.maxSeconds");
    flag = checkVideoDuration(duration, maxSeconds, form.get("allowTrim") === "1" || form.get("allowTrim") === "true");
  }

  let defectLevel: DefectLevel | null = null;
  let notes: DefectNotes = { noteZh: null, noteKo: null, noteEn: null };
  if (category === "defects") {
    const lv = form.get("defectLevel");
    defectLevel = isDefectLevel(lv) ? lv : "minor"; // demo default 경미
    notes = { noteZh: cleanNote(form.get("noteZh")), noteKo: cleanNote(form.get("noteKo")), noteEn: cleanNote(form.get("noteEn")) };
  }

  const id = "m" + randomBytes(10).toString("hex");
  // the original upload keeps this key (kept after processing — see mediaFileKeys)
  const key = `listings/${listingId}/${id}.${s.ext}`;
  const storage = getStorage();
  await storage.put(key, buf, s.mime);
  // photos: downscale (> 2048 px) + 480 px thumb right away; on failure the original stays `uploaded` and the worker
  // retries. Videos: always `uploaded` → worker transcodes (src/server/media/pipeline.ts).
  const processed = s.kind === "photo" ? await processUploadedPhoto(storage, buf, s.ext, s.mime, listingId, id) : null;
  const last = await db.media.findFirst({ where: { listingId, category }, orderBy: { sort: "desc" }, select: { sort: true } });
  try {
    const m = await db.$transaction(async (tx) => {
      const m = await tx.media.create({
        data: {
          id, listingId, ownerType: "LISTING", ownerId: listingId, category, kind: s.kind, storageKey: key, mime: s.mime,
          sizeBytes: buf.byteLength, durationSec: duration === null ? null : Math.ceil(duration),
          width: probe?.width ?? null, height: probe?.height ?? null, processStatus: "uploaded", flag, defectLevel, ...notes,
          sort: (last?.sort ?? -1) + 1, uploadedBy: actor.id,
          ...(processed?.fields ?? {}),
        },
      });
      await writeAudit(tx, { actor, action: "listing.media.add", targetType: "listing", targetId: listingId, after: { ...m, originalKey: key }, ip });
      await reopenImportReview(tx, actor, l);
      return m;
    });
    return { media: m, listing: await getListing(actor, listingId) };
  } catch (e) {
    for (const k of [key, ...(processed?.keys ?? [])]) await storage.delete(k).catch(() => {});
    throw e;
  }
}

async function processUploadedPhoto(storage: ReturnType<typeof getStorage>, buf: Uint8Array, ext: string, mime: string, listingId: string, mediaId: string) {
  const dir = await mediaWorkDir();
  try {
    const file = path.join(dir, `in.${ext}`);
    await writeFile(file, buf);
    return await storeProcessedPhoto(storage, { file, mime, prefix: `listings/${listingId}`, mediaId }, dir);
  } catch (e) {
    console.warn(`[media] photo processing deferred to worker (${mediaId}):`, e instanceof Error ? e.message.slice(0, 300) : e);
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function loadMedia(actor: Actor, listingId: string, mediaId: string) {
  assertMediaEditor(actor);
  const listing = await loadListingForMedia(actor, listingId);
  const m = await getDb().media.findFirst({ where: { id: mediaId, listingId } });
  if (!m) throw notFound();
  return Object.assign(m, { listing });
}

/**
 * PATCH /api/listings/:id/media/:mediaId {category?, defectLevel?, noteZh?, noteKo?, noteEn?}
 *  - category: move to another category of the same kind (limits apply; appended at the end) — e.g. fixing the
 *    category of imported media during the import review
 *  - defect level / notes: defect photos only
 *  - isReference (참고 이미지 tag shown to customers): ADMIN only — never part of the broker's work
 */
export async function patchListingMedia(actor: Actor, listingId: string, mediaId: string, body: { category?: unknown; defectLevel?: unknown; noteZh?: unknown; noteKo?: unknown; noteEn?: unknown; isReference?: unknown }, ip: string) {
  if (body.isReference !== undefined) {
    if (actor.role !== "ADMIN") throw forbidden("참고 이미지 표시는 운영자만 바꿀 수 있습니다.");
    if (typeof body.isReference !== "boolean") throw badRequest("VALIDATION", "isReference는 true/false 여야 합니다.");
  }
  const m = await loadMedia(actor, listingId, mediaId);
  const data: Partial<Pick<Media, "defectLevel" | "noteZh" | "noteKo" | "noteEn" | "category" | "sort" | "isReference">> = {};
  let category = m.category;
  if (body.category !== undefined && body.category !== m.category) {
    if (!isMediaCategory(body.category)) throw badRequest("CATEGORY_REQUIRED", "사진·영상 분류가 올바르지 않습니다.");
    const db = getDb();
    checkMediaSlot(m.listing, body.category, m.kind, await db.media.count({ where: { listingId, category: body.category } }));
    const last = await db.media.findFirst({ where: { listingId, category: body.category }, orderBy: { sort: "desc" }, select: { sort: true } });
    category = data.category = body.category;
    data.sort = (last?.sort ?? -1) + 1;
    if (body.category !== "defects") Object.assign(data, { defectLevel: null, noteZh: null, noteKo: null, noteEn: null });
    else if (!m.defectLevel) data.defectLevel = "minor";
  }
  const touchesDefect = body.defectLevel !== undefined || DEFECT_NOTE_KEYS.some((k) => body[k] !== undefined);
  if (touchesDefect && category !== "defects") throw badRequest("NOT_DEFECT", "하자 사진에만 정도·설명을 붙일 수 있습니다.");
  const touchesRef = typeof body.isReference === "boolean" && body.isReference !== m.isReference;
  if (touchesRef) data.isReference = body.isReference as boolean;
  if (!touchesDefect && data.category === undefined && !touchesRef) {
    // re-sending the current reference flag is a no-op, not an error
    if (typeof body.isReference === "boolean") return getListing(actor, listingId);
    throw badRequest("VALIDATION", "바꿀 항목이 없습니다.");
  }
  if (body.defectLevel !== undefined) {
    if (!isDefectLevel(body.defectLevel)) throw badRequest("VALIDATION", "하자 정도가 올바르지 않습니다.");
    data.defectLevel = body.defectLevel;
  }
  for (const k of DEFECT_NOTE_KEYS) {
    const v = body[k];
    if (v === undefined) continue;
    if (v !== null && typeof v !== "string") throw badRequest("VALIDATION", "설명이 올바르지 않습니다.");
    data[k] = cleanNote(v);
  }
  await getDb().$transaction(async (tx) => {
    await tx.media.update({ where: { id: mediaId }, data });
    await writeAudit(tx, { actor, action: "listing.media.edit", targetType: "listing", targetId: listingId, before: { id: mediaId, category: m.category, sort: m.sort, defectLevel: m.defectLevel, noteZh: m.noteZh, noteKo: m.noteKo, noteEn: m.noteEn, isReference: m.isReference }, after: { id: mediaId, ...data }, ip });
    await reopenImportReview(tx, actor, m.listing);
  });
  return getListing(actor, listingId);
}

export async function deleteListingMedia(actor: Actor, listingId: string, mediaId: string, ip: string) {
  const { listing, ...m } = await loadMedia(actor, listingId, mediaId);
  await getDb().$transaction(async (tx) => {
    await tx.media.delete({ where: { id: mediaId } });
    await writeAudit(tx, { actor, action: "listing.media.delete", targetType: "listing", targetId: listingId, before: m, ip });
    await reopenImportReview(tx, actor, listing);
  });
  // files may be shared with media of other listings (이전 자료 불러오기) → only unreferenced ones are deleted
  await deleteUnreferencedKeys(mediaFileKeys(m));
  return getListing(actor, listingId);
}

/** 사진 배치: set the order of all media in one category. `ids` must be exactly that category's media. */
export async function reorderListingMedia(actor: Actor, listingId: string, category: unknown, ids: unknown, ip: string) {
  assertMediaEditor(actor);
  const listing = await loadListingForMedia(actor, listingId);
  if (!isMediaCategory(category)) throw badRequest("CATEGORY_REQUIRED", "분류가 올바르지 않습니다.");
  if (!Array.isArray(ids) || ids.some((x) => typeof x !== "string")) throw badRequest("VALIDATION", "ids 배열이 필요합니다.");
  const db = getDb();
  const cur = await db.media.findMany({ where: { listingId, category }, orderBy: { sort: "asc" }, select: { id: true } });
  const a = new Set(cur.map((x) => x.id));
  if (ids.length !== a.size || new Set(ids).size !== ids.length || !ids.every((x) => a.has(x as string)))
    throw badRequest("IDS_MISMATCH", "해당 분류의 모든 사진 id를 한 번씩 보내야 합니다.");
  await db.$transaction(async (tx) => {
    for (let i = 0; i < ids.length; i++) await tx.media.update({ where: { id: ids[i] as string }, data: { sort: i } });
    await writeAudit(tx, { actor, action: "listing.media.reorder", targetType: "listing", targetId: listingId, before: { category, ids: cur.map((x) => x.id) }, after: { category, ids }, ip });
    await reopenImportReview(tx, actor, listing);
  });
  return getListing(actor, listingId);
}

/** Who may download a media file. Public: approved listing, not flagged. Otherwise staff with listing read access. */
export async function authorizeMediaRead(actor: Actor | null, mediaId: string) {
  const m = await getDb().media.findUnique({ where: { id: mediaId }, include: { listing: { select: { id: true, status: true, officeId: true, propertyId: true, firstApprovedAt: true, office: { select: { active: true } } } } } });
  if (!m) throw notFound();
  // 거래 중단: media of a deactivated office's listings are not public (src/server/partner-status.ts)
  const isPublic = m.ownerType === "LISTING" && m.listing?.status === "approved" && m.listing.office.active && isPublicMedia(m);
  if (isPublic) return { media: m, isPublic: true };
  if (actor && m.listing && canAccessListing(actor, m.listing, "read")) return { media: m, isPublic: false };
  // unit history (owner decision 2026-12-04): any broker office may preview media of a unit's listing that was approved
  // at least once, to decide what to import (GET /api/properties/:id, propertySuggestions)
  if (actor?.role === "BROKER" && m.listing?.propertyId && m.listing.firstApprovedAt) return { media: m, isPublic: false };
  if (actor && actor.role === "ADMIN") return { media: m, isPublic: false };
  throw notFound();
}
