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
 */
export function mediaFileKeys(m: Pick<Media, "id" | "listingId" | "ownerType" | "ownerId" | "storageKey" | "thumbKey">): string[] {
  const prefix = mediaPrefix(m);
  const keys = new Set([m.storageKey, ...(m.thumbKey ? [m.thumbKey] : []), ...ORIGINAL_EXTS.map((e) => `${prefix}/${m.id}.${e}`)]);
  return [...keys].filter((k) => !k.startsWith("raw/") && !k.startsWith("private/"));
}
