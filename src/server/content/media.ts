/**
 * Photos / videos of content (media table, owner_type = SHOP_ITEM | TOUR | TRAVEL_PRODUCT | PARTNER).
 * Upload rules: file type sniffed (never trusted from the client), size limits and video length (setting
 * media.video.maxSeconds, trim flag) as for listings, per-type slots in CONTENT_MEDIA_SLOTS. Files are stored under
 * mediaPrefix() with processStatus `uploaded`; the media worker (src/server/media/pipeline.ts — not owned here)
 * transcodes videos and makes thumbnails. Customers see photos at once and videos once processed (isPublicMedia).
 */
import { randomBytes } from "node:crypto";
import { CONTENT_MEDIA_SLOTS, type ContentType } from "@/lib/content-fields";
import { writeAudit } from "../audit";
import { ApiError, badRequest, forbidden, notFound } from "../errors";
import { getDb, type Db, type Media } from "../db";
import { contentPartnerActive } from "../partner-status";
import { UPLOAD } from "../config";
import { getSetting } from "../settings";
import { getStorage } from "../storage";
import { mediaFileKeys, mediaPrefix } from "../media/keys";
import { probeBuffer } from "../media/probe";
import { checkSize, checkVideoDuration, isPublicMedia } from "../media/rules";
import { sniff } from "../media/sniff";
import { authorizeMediaRead } from "../media/service";
import { can } from "../rbac/permissions";
import type { Actor } from "../rbac/ownership";
import { assertContentAccess, canAccessContent, OWN_ACTION } from "./access";
import { delegate, ownerRef } from "./repo";

type Slot = "photo" | "video" | "mapWide";

function assertMediaWriter(actor: Actor, type: ContentType) {
  if (!can(actor.role, "content:manage") && !can(actor.role, OWN_ACTION[type])) throw forbidden();
}

async function loadOwner(db: Db, actor: Actor, type: ContentType, id: string) {
  const row = await delegate(db, type).findUnique({ where: { id } });
  assertContentAccess(actor, row ? ownerRef(type, row) : null, "write");
  return row!;
}

/** Pure slot check (exported for tests). */
export function checkContentMediaSlot(type: ContentType, category: string, kind: "photo" | "video", existing: number) {
  const slot = CONTENT_MEDIA_SLOTS[type][category as Slot];
  if (!slot) throw new ApiError(400, "CATEGORY_NOT_ALLOWED", "이 항목에서는 사용할 수 없는 사진·영상 분류입니다.", { category, allowed: Object.keys(CONTENT_MEDIA_SLOTS[type]) });
  if (slot.kind !== kind) throw new ApiError(400, "WRONG_MEDIA_KIND", slot.kind === "video" ? "동영상만 올릴 수 있습니다." : "사진만 올릴 수 있습니다.", { category, expected: slot.kind });
  if (existing >= slot.max) throw new ApiError(409, "CATEGORY_FULL", `${slot.ko}: 최대 ${slot.max}개까지 올릴 수 있습니다.`, { category, max: slot.max });
}

/** Role + ownership check, run by the route BEFORE the (large) multipart body is read. */
export async function assertContentMediaWritable(actor: Actor, type: ContentType, id: string, db: Db = getDb()) {
  assertMediaWriter(actor, type);
  await loadOwner(db, actor, type, id);
}

/** POST /api/content/:type/:id/media — multipart: file, category (photo|video|mapWide), [durationSec], [allowTrim=1] */
export async function uploadContentMedia(actor: Actor, type: ContentType, id: string, form: FormData, ip: string, db: Db = getDb()) {
  assertMediaWriter(actor, type);
  await loadOwner(db, actor, type, id);
  const file = form.get("file");
  if (!(file instanceof File)) throw badRequest("FILE_REQUIRED", "파일을 선택하세요.");
  const category = String(form.get("category") ?? "");
  const buf = new Uint8Array(await file.arrayBuffer());
  const s = sniff(buf);
  if (!s) throw new ApiError(415, "UNSUPPORTED_TYPE", "지원하지 않는 파일 형식입니다 (사진: JPG·PNG·WebP, 동영상: MP4·MOV·WebM).");
  const allowed: readonly string[] = s.kind === "video" ? UPLOAD.VIDEO_MIME : UPLOAD.PHOTO_MIME;
  if (!allowed.includes(s.mime)) throw new ApiError(415, "UNSUPPORTED_TYPE", "지원하지 않는 파일 형식입니다.");
  checkSize(s.kind, buf.byteLength);
  const existing = await db.media.count({ where: { ownerType: type, ownerId: id, category: category as Media["category"] } });
  checkContentMediaSlot(type, category, s.kind, existing);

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

  const mediaId = "m" + randomBytes(10).toString("hex");
  const key = `${mediaPrefix({ listingId: null, ownerType: type, ownerId: id })}/${mediaId}.${s.ext}`;
  const storage = getStorage();
  await storage.put(key, buf, s.mime);
  const last = await db.media.findFirst({ where: { ownerType: type, ownerId: id, category: category as Media["category"] }, orderBy: { sort: "desc" }, select: { sort: true } });
  try {
    await db.$transaction(async (tx) => {
      const m = await tx.media.create({
        data: {
          id: mediaId, listingId: null, ownerType: type, ownerId: id, category: category as Media["category"], kind: s.kind, storageKey: key, mime: s.mime,
          sizeBytes: buf.byteLength, durationSec: duration === null ? null : Math.ceil(duration), width: probe?.width ?? null, height: probe?.height ?? null,
          processStatus: "uploaded", flag, sort: (last?.sort ?? -1) + 1, uploadedBy: actor.id,
        },
      });
      await writeAudit(tx, { actor, action: "content.media.add", targetType: type, targetId: id, after: m, ip });
    });
  } catch (e) {
    await storage.delete(key).catch(() => {});
    throw e;
  }
  return { mediaId, flag };
}

export async function deleteContentMedia(actor: Actor, type: ContentType, id: string, mediaId: string, ip: string, db: Db = getDb()) {
  assertMediaWriter(actor, type);
  await loadOwner(db, actor, type, id);
  const m = await db.media.findFirst({ where: { id: mediaId, ownerType: type, ownerId: id } });
  if (!m) throw notFound();
  await db.$transaction(async (tx) => {
    await tx.media.delete({ where: { id: mediaId } });
    await writeAudit(tx, { actor, action: "content.media.delete", targetType: type, targetId: id, before: m, ip });
  });
  for (const k of mediaFileKeys(m)) await getStorage().delete(k).catch(() => {});
  return { id: mediaId, deleted: true };
}

/** POST /api/content/:type/:id/media/reorder {category, ids} — ids must be exactly that category's media */
export async function reorderContentMedia(actor: Actor, type: ContentType, id: string, category: unknown, ids: unknown, ip: string, db: Db = getDb()) {
  assertMediaWriter(actor, type);
  await loadOwner(db, actor, type, id);
  if (typeof category !== "string" || !CONTENT_MEDIA_SLOTS[type][category as Slot]) throw badRequest("CATEGORY_REQUIRED", "분류가 올바르지 않습니다.");
  if (!Array.isArray(ids) || ids.some((x) => typeof x !== "string")) throw badRequest("VALIDATION", "ids 배열이 필요합니다.");
  const cur = await db.media.findMany({ where: { ownerType: type, ownerId: id, category: category as Media["category"] }, orderBy: { sort: "asc" }, select: { id: true } });
  const a = new Set(cur.map((x) => x.id));
  if (ids.length !== a.size || new Set(ids).size !== ids.length || !ids.every((x) => a.has(x as string)))
    throw badRequest("IDS_MISMATCH", "해당 분류의 모든 사진 id를 한 번씩 보내야 합니다.");
  await db.$transaction(async (tx) => {
    for (let i = 0; i < ids.length; i++) await tx.media.update({ where: { id: ids[i] as string }, data: { sort: i } });
    await writeAudit(tx, { actor, action: "content.media.reorder", targetType: type, targetId: id, before: { category, ids: cur.map((x) => x.id) }, after: { category, ids }, ip });
  });
  return { category, ids };
}

const CONTENT_OWNER_TYPES = new Set(["SHOP_ITEM", "TOUR", "TRAVEL_PRODUCT", "PARTNER"]);

/**
 * GET /api/media/:id authorization for every owner type. Listing (and store) media → the media module's rule.
 * Content media: public when the content is approved and the file is public (isPublicMedia); otherwise staff with read
 * access to that content (ADMIN, owner, INTERPRETER for non-draft); else 404.
 */
export async function authorizeAnyMediaRead(actor: Actor | null, mediaId: string, db: Db = getDb()) {
  const m = await db.media.findUnique({ where: { id: mediaId } });
  if (!m) throw notFound();
  if (!CONTENT_OWNER_TYPES.has(m.ownerType)) return authorizeMediaRead(actor, mediaId);
  const type = m.ownerType as ContentType;
  const row = await delegate(db, type).findUnique({ where: { id: m.ownerId } });
  if (!row) throw notFound();
  if (row.status === "approved" && isPublicMedia(m) && (await contentPartnerActive(db, type, row))) return { media: m, isPublic: true };
  if (actor && can(actor.role, "content:read") && canAccessContent(actor, ownerRef(type, row), "read")) return { media: m, isPublic: false };
  throw notFound();
}
