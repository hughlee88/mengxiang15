import { authed, json, readJson } from "@/server/http";
import { importFromListing } from "@/server/listings/import";

/**
 * POST /api/listings/:id/import-from {sourceListingId, parts:{media, legalFixed, legalExtra?, interiorMedia?, terms, text, translations}}
 * 이전 자료 불러오기 — BROKER (own office, draft target) or ADMIN → { report, listing }
 */
export const POST = authed<{ id: string }>({ action: "listing:import" }, async ({ req, params, user, ip }) =>
  json(await importFromListing(user, params.id, await readJson(req), ip)),
);
