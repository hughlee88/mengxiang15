import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { createPartyType, listPartyTypes } from "@/server/settlement/party-types";

/** GET /api/admin/party-types[?active=1] — all party types (incl. inactive unless active=1). ADMIN */
export const GET = authed({ action: "feerules:read" }, async ({ req }) => {
  const activeOnly = req.nextUrl.searchParams.get("active") === "1";
  return json({ items: await listPartyTypes(getDb(), { includeInactive: !activeOnly }) });
});

/** POST /api/admin/party-types { code, nameKo, resolver, sort?, active? } — ADMIN, audited */
export const POST = authed({ action: "feerules:write" }, async ({ req, user, ip }) =>
  json(await createPartyType(getDb(), await readJson(req), user, ip), { status: 201 }),
);
