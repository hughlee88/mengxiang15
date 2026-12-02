import { open, notFound } from "@/server/http";
import { authorizeAnyMediaRead } from "@/server/content/media";
import { getStorage } from "@/server/storage";

/**
 * GET /api/media/:id[?v=thumb] — streams the file (videos: the processed 720p H.264 file; v=thumb: 480 px photo thumb or
 * video poster, JPEG). Public for approved listings and public media (isPublicMedia: videos only when ready); otherwise requires a staff
 * session with access to the listing (404 otherwise). Content media (shop items / tours / travel products / partners):
 * public when the content is approved (src/server/content/media.ts authorizeAnyMediaRead). Supports HTTP Range (video seeking on iOS).
 */
export const GET = open<{ id: string }>(async ({ req, params, user }) => {
  const { media, isPublic } = await authorizeAnyMediaRead(user, params.id);
  const key = req.nextUrl.searchParams.get("v") === "thumb" && media.thumbKey ? media.thumbKey : media.storageKey;
  // thumbnails / posters are always JPEG; the main file has its own type
  const mime = key !== media.storageKey ? "image/jpeg" : media.mime;
  const storage = getStorage();
  const st = await storage.stat(key);
  if (!st) throw notFound();
  const headers = new Headers({
    "content-type": mime,
    "accept-ranges": "bytes",
    "cache-control": isPublic ? "public, max-age=86400" : "private, no-store",
    "x-content-type-options": "nosniff",
  });
  const range = req.headers.get("range");
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  if (m && (m[1] || m[2])) {
    let start: number, end: number;
    if (m[1]) {
      start = Number(m[1]);
      end = m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
    } else {
      const suffix = Number(m[2]);
      start = Math.max(st.size - suffix, 0);
      end = st.size - 1;
    }
    if (start >= st.size || start > end) {
      return new Response(null, { status: 416, headers: { "content-range": `bytes */${st.size}` } });
    }
    const obj = await storage.get(key, { start, end });
    if (!obj) throw notFound();
    headers.set("content-range", `bytes ${start}-${end}/${st.size}`);
    headers.set("content-length", String(end - start + 1));
    return new Response(obj.stream, { status: 206, headers });
  }
  const obj = await storage.get(key);
  if (!obj) throw notFound();
  headers.set("content-length", String(obj.size));
  return new Response(obj.stream, { status: 200, headers });
});
