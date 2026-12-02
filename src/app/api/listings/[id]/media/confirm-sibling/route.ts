import { authed, json, readJson } from "@/server/http";
import { confirmSiblingMedia } from "@/server/listings/import";

/** POST /api/listings/:id/media/confirm-sibling {ids: string[]} | {all: true} — ADMIN → { confirmed, listing } */
export const POST = authed<{ id: string }>({ action: "listing:import_review" }, async ({ req, params, user, ip }) =>
  json(await confirmSiblingMedia(user, params.id, await readJson(req), ip)),
);
