import { authed, json, readJson } from "@/server/http";
import { transitionListing } from "@/server/listings/service";
import { transitionSchema } from "@/server/listings/validate";

/**
 * POST /api/listings/:id/transition { action: submit|withdraw|approve|reject|hide|unhide|close_contract|relist, reason? }
 * close_contract (계약 완료(비공개)) / relist (다시 공개): BROKER own office or ADMIN; a repeated press is a no-op and the
 * response carries `notice` (src/server/listings/status.ts).
 */
export const POST = authed<{ id: string }>({ action: "listing:read" }, async ({ req, params, user, ip }) => {
  const { action, reason } = transitionSchema.parse(await readJson(req));
  return json(await transitionListing(user, params.id, action, reason, ip));
});
