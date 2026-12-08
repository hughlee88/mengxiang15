import { authed, json, readJson } from "@/server/http";
import { deleteListingMedia, patchListingMedia } from "@/server/media/service";

type P = { id: string; mediaId: string };

/** PATCH /api/listings/:id/media/:mediaId { category?, defectLevel?, noteZh?, noteKo?, noteEn? (defects only), isReference? (ADMIN only) } */
export const PATCH = authed<P>({ action: "listing:media" }, async ({ req, params, user, ip }) =>
  json(await patchListingMedia(user, params.id, params.mediaId, ((await readJson(req)) ?? {}) as Record<string, unknown>, ip)),
);

/** DELETE /api/listings/:id/media/:mediaId */
export const DELETE = authed<P>({ action: "listing:media" }, async ({ params, user, ip }) =>
  json(await deleteListingMedia(user, params.id, params.mediaId, ip)),
);
