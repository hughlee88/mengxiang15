import { z } from "zod";
import { badRequest, json, open, readJson } from "@/server/http";
import { limitOrThrow } from "@/server/auth/guard";
import { COOKIES, PUBLIC_LIMITS } from "@/server/config";
import { checkSellUploadLength, deleteSellPhoto, sellPhotoLimits, uploadSellPhoto } from "@/server/inquiries/sell-photos";
import { isVisitorId } from "@/server/tracking/scan";

/**
 * POST /api/public/inquiries/sell-photos — 我要卖 photo upload (members and non-members), multipart/form-data with
 * ONE file in field `file`. Needs the visitor cookie (m15_vid, set on every page). JPEG / PNG / WebP / HEIC by magic
 * bytes, ≤ setting sellRequest.photoMaxBytes. Stored privately (re-encoded JPEG, metadata stripped).
 * 201 {token, expiresAt, width, height, sizeBytes, maxPhotos} — send the token in POST /api/public/inquiries photoTokens[].
 * 400 VISITOR_REQUIRED | EMPTY_FILE | FILE_REQUIRED | BAD_CONTENT_TYPE; 411 LENGTH_REQUIRED; 413 FILE_TOO_LARGE;
 * 415 UNSUPPORTED_TYPE; 409 SELL_PHOTOS_DISABLED; 422 PHOTO_UNREADABLE; 429 RATE_LIMITED | TOO_MANY_PENDING;
 * 503 PHOTO_PROCESSING_UNAVAILABLE.
 */
export const POST = open(async ({ req, ip }) => {
  const vid = req.cookies.get(COOKIES.visitor)?.value;
  const visitorId = isVisitorId(vid) ? vid : null;
  if (!visitorId) throw badRequest("VISITOR_REQUIRED", "페이지를 새로 고친 뒤 다시 올려 주세요.");
  limitOrThrow("sellph-ip", ip, PUBLIC_LIMITS.SELL_PHOTO_PER_IP);
  limitOrThrow("sellph-vid", visitorId, PUBLIC_LIMITS.SELL_PHOTO_PER_VISITOR);
  const ct = req.headers.get("content-type") ?? "";
  if (!ct.toLowerCase().startsWith("multipart/form-data")) throw badRequest("BAD_CONTENT_TYPE", "multipart/form-data 요청이어야 합니다.");
  const { maxBytes } = await sellPhotoLimits();
  const lenHeader = req.headers.get("content-length");
  checkSellUploadLength(lenHeader !== null && /^\d+$/.test(lenHeader) ? Number(lenHeader) : null, maxBytes);
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw badRequest("BAD_MULTIPART", "업로드 형식이 올바르지 않습니다.");
  }
  const files = form.getAll("file").filter((f): f is File => typeof f !== "string");
  if (files.length !== 1) throw badRequest("FILE_REQUIRED", "사진 1장을 file 필드로 보내세요.");
  const r = await uploadSellPhoto({ bytes: new Uint8Array(await files[0]!.arrayBuffer()), visitorId, ip });
  return json(r, { status: 201 });
});

const delBody = z.object({ token: z.string().max(100) }).strict();

/** DELETE /api/public/inquiries/sell-photos {token} — remove an unsubmitted photo (same visitor cookie). 200 {deleted} */
export const DELETE = open(async ({ req }) => {
  const vid = req.cookies.get(COOKIES.visitor)?.value;
  const b = delBody.parse(await readJson(req));
  return json(await deleteSellPhoto(b.token, isVisitorId(vid) ? vid : null));
});
