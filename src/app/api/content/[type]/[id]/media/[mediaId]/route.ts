import { authed, json } from "@/server/http";
import { deleteContentMedia } from "@/server/content/media";
import { getContent, parseContentType } from "@/server/content/service";

type P = { type: string; id: string; mediaId: string };

/** DELETE /api/content/:type/:id/media/:mediaId — owner or ADMIN → StaffContent */
export const DELETE = authed<P>({}, async ({ params, user, ip }) => {
  const type = parseContentType(params.type);
  await deleteContentMedia(user, type, params.id, params.mediaId, ip);
  return json(await getContent(user, type, params.id));
});
