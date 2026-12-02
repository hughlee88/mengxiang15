import { authed, json, readJson } from "@/server/http";
import { contentTransitionSchema } from "@/server/content/schemas";
import { parseContentType, transitionContent } from "@/server/content/service";

type P = { type: string; id: string };

/**
 * POST /api/content/:type/:id/transition { action: submit|withdraw|approve|reject|hide|unhide, reason? }
 * submit / withdraw: owner or ADMIN. approve / reject / hide / unhide: ADMIN only (403). approve / unhide → 422
 * CONTENT_INCOMPLETE {missing}; reject needs reason (400 REASON_REQUIRED); wrong state → 409 INVALID_TRANSITION.
 */
export const POST = authed<P>({}, async ({ req, params, user, ip }) => {
  const b = contentTransitionSchema.parse(await readJson(req));
  return json(await transitionContent(user, parseContentType(params.type), params.id, b.action, b.reason, ip));
});
