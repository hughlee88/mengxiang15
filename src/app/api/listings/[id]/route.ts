import { authed, json, readJson } from "@/server/http";
import { deleteListing, getListing, updateListing } from "@/server/listings/service";

type P = { id: string };

/** GET /api/listings/:id — staff detail */
export const GET = authed<P>({ action: "listing:read" }, async ({ params, user }) => json(await getListing(user, params.id)));

/** PATCH /api/listings/:id — field-level permissions enforced (legal/terms/est BROKER only; area ADMIN+BROKER) */
export const PATCH = authed<P>({ action: "listing:update" }, async ({ req, params, user, ip }) =>
  json(await updateListing(user, params.id, await readJson(req), ip)),
);

/** DELETE /api/listings/:id — draft only */
export const DELETE = authed<P>({ action: "listing:delete" }, async ({ params, user, ip }) => json(await deleteListing(user, params.id, ip)));
