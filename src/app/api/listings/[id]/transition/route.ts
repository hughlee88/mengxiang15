import { authed, json, readJson } from "@/server/http";
import { transitionListing } from "@/server/listings/service";
import { transitionSchema } from "@/server/listings/validate";

/** POST /api/listings/:id/transition { action: submit|withdraw|approve|reject|hide|unhide, reason? } */
export const POST = authed<{ id: string }>({ action: "listing:read" }, async ({ req, params, user, ip }) => {
  const { action, reason } = transitionSchema.parse(await readJson(req));
  return json(await transitionListing(user, params.id, action, reason, ip));
});
