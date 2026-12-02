import type { Media } from "../db";

/** storage prefix for derived files of a media row */
export function mediaPrefix(m: Pick<Media, "listingId" | "ownerType" | "ownerId">): string {
  return m.listingId ? `listings/${m.listingId}` : `media/${m.ownerType.toLowerCase()}/${m.ownerId}`;
}

const ORIGINAL_EXTS = ["mp4", "mov", "webm", "jpg", "png", "webp"];

/**
 * Every stored file that belongs to a media row (for deletion): served file, thumbnail and the kept original upload
 * (`<prefix>/<id>.<ext>` — the pre-processing key; no column records it, so all upload extensions are listed).
 * Raw originals (raw/…, 자료 올리기) are excluded — they belong to raw_assets.
 * Imported copies (이전 자료 불러오기) share only storageKey / thumbKey (reference-counted in refs.ts); the source row's
 * kept original upload is not referenced by any column and is deleted with the source row. Accepted (QA 2026-12-04):
 * the original is never read after processing (audit trail only) and the copies keep the served file + thumbnail.
 */
export function mediaFileKeys(m: Pick<Media, "id" | "listingId" | "ownerType" | "ownerId" | "storageKey" | "thumbKey">): string[] {
  const prefix = mediaPrefix(m);
  const keys = new Set([m.storageKey, ...(m.thumbKey ? [m.thumbKey] : []), ...ORIGINAL_EXTS.map((e) => `${prefix}/${m.id}.${e}`)]);
  return [...keys].filter((k) => !k.startsWith("raw/") && !k.startsWith("private/"));
}
