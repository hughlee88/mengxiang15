import { MEDIA_CATEGORIES, mediaCategoriesFor, type ListingSec, type MediaCategory, type PropertyType } from "@/lib/listing-fields";
import { ApiError } from "../errors";
import { UPLOAD } from "../config";

export function isMediaCategory(v: unknown): v is MediaCategory {
  return typeof v === "string" && v in MEDIA_CATEGORIES;
}

/** Category allowed for the listing (land restrictions), kind matches, count under the per-category max. */
export function checkMediaSlot(
  listing: { sec: ListingSec; ptype: PropertyType | null },
  category: MediaCategory,
  kind: "photo" | "video",
  existingInCategory: number,
): void {
  if (!mediaCategoriesFor(listing).includes(category))
    throw new ApiError(400, "CATEGORY_NOT_ALLOWED", "이 매물 유형에서는 사용할 수 없는 사진·영상 분류입니다.", { category });
  const def = MEDIA_CATEGORIES[category];
  if (def.kind !== kind)
    throw new ApiError(400, "WRONG_MEDIA_KIND", def.kind === "video" ? "동영상만 올릴 수 있습니다." : "사진만 올릴 수 있습니다.", { category, expected: def.kind });
  if (existingInCategory >= def.max)
    throw new ApiError(409, "CATEGORY_FULL", `${def.ko}: 최대 ${def.max}개까지 올릴 수 있습니다.`, { category, max: def.max });
}

export function checkSize(kind: "photo" | "video", size: number): void {
  const max = kind === "video" ? UPLOAD.VIDEO_MAX_BYTES : UPLOAD.PHOTO_MAX_BYTES;
  if (size <= 0) throw new ApiError(400, "EMPTY_FILE", "빈 파일입니다.");
  if (size > max) throw new ApiError(413, "FILE_TOO_LARGE", `파일이 너무 큽니다 (최대 ${Math.floor(max / 1024 / 1024)}MB).`, { maxBytes: max });
}

/** Video length rule (settings media.video.maxSeconds). Returns a flag when trimming was accepted. */
export function checkVideoDuration(durationSec: number | null, maxSeconds: number, allowTrim: boolean): string | null {
  if (durationSec === null || durationSec <= maxSeconds) return null;
  if (allowTrim) return "needs_trim";
  throw new ApiError(422, "VIDEO_TOO_LONG", `동영상은 ${maxSeconds}초 이하만 올릴 수 있습니다. 잘라서 올리거나, 자동 자르기를 선택하세요.`, {
    durationSec: Math.round(durationSec * 10) / 10,
    maxSeconds,
  });
}

/**
 * 하자 설명: zh-CN (customers), ko (Korean staff / ko customers). Max length per language. noteEn is legacy (English was
 * removed): still accepted from old clients and stored, never shown.
 */
export const DEFECT_NOTE_MAX = 120;
export const DEFECT_NOTE_KEYS = ["noteZh", "noteKo", "noteEn"] as const;
export type DefectNotes = { noteZh: string | null; noteKo: string | null; noteEn: string | null };

export function cleanNote(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  return String(v).trim().slice(0, DEFECT_NOTE_MAX) || null;
}

/**
 * Customer visibility of one media row (listing must be approved — checked by the caller):
 *  - flagged rows are hidden (needs_trim, failed:<CODE>, …)
 *  - failed rows are hidden
 *  - videos only once processed (`ready` — the transcoded 720p H.264 file, never the raw upload)
 *  - photos also while `uploaded` (the original is a size-checked JPG/PNG/WebP; the worker adds the thumb/downscale)
 */
export function isPublicMedia(m: { kind: string; processStatus: string; flag: string | null }): boolean {
  if (m.flag || m.processStatus === "failed") return false;
  return m.kind !== "video" || m.processStatus === "ready";
}
