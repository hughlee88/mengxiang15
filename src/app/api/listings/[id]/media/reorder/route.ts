import { authed, json, readJson } from "@/server/http";
import { reorderListingMedia } from "@/server/media/service";

/** POST /api/listings/:id/media/reorder { category, ids: string[] } — 사진 배치 (ADMIN + BROKER) */
export const POST = authed<{ id: string }>({ action: "listing:media" }, async ({ req, params, user, ip }) => {
  const body = (await readJson(req)) as { category?: unknown; ids?: unknown };
  return json(await reorderListingMedia(user, params.id, body?.category, body?.ids, ip));
});
