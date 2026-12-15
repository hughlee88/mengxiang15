/**
 * Customer visibility of one media row (listing must be approved — checked by the caller):
 *  - flagged rows are hidden (needs_trim, failed:<CODE>, …)
 *  - failed rows are hidden
 *  - videos only once processed (`ready` — the transcoded 720p H.264 file, never the raw upload)
 *  - photos also while `uploaded` (the original is a size-checked JPG/PNG/WebP; the worker adds the thumb/downscale)
 * Shared by the server (public serializers) and the staff editor (승인 시 '사진 없음' 경고).
 */
export function isPublicMedia(m: { kind: string; processStatus: string; flag: string | null }): boolean {
  if (m.flag || m.processStatus === "failed") return false;
  return m.kind !== "video" || m.processStatus === "ready";
}
