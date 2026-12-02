import { authed, json, readJson } from "@/server/http";
import { reorderContentMedia } from "@/server/content/media";
import { getContent, parseContentType } from "@/server/content/service";

type P = { type: string; id: string };

/** POST /api/content/:type/:id/media/reorder { category, ids[] } — owner or ADMIN → StaffContent */
export const POST = authed<P>({}, async ({ req, params, user, ip }) => {
  const type = parseContentType(params.type);
  const b = (await readJson(req)) as { category?: unknown; ids?: unknown };
  await reorderContentMedia(user, type, params.id, b?.category, b?.ids, ip);
  return json(await getContent(user, type, params.id));
});
