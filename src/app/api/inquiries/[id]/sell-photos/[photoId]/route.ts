import { authed } from "@/server/http";
import { authorizeSellPhotoDownload } from "@/server/inquiries/sell-photos";
import { streamStoredObject } from "@/server/stream-file";

type P = { id: string; photoId: string };

/**
 * GET /api/inquiries/:id/sell-photos/:photoId[?size=thumb] — 我要卖 photo of an inquiry. ADMIN only (other roles 403,
 * a photo of another inquiry 404). Every request is written to pii_access_logs. Never cached.
 */
export const GET = authed<P>({ action: "inquiry:sell_photos" }, async ({ req, params, user, ip }) => {
  const size = req.nextUrl.searchParams.get("size") === "thumb" ? "thumb" : "full";
  const p = await authorizeSellPhotoDownload(user, params.id, params.photoId, size, ip);
  return streamStoredObject(req, p.key, {
    "content-type": p.mime,
    "content-disposition": `inline; filename="sell-${p.id}${size === "thumb" ? "-thumb" : ""}.jpg"`,
    "cache-control": "private, no-store",
  });
});
