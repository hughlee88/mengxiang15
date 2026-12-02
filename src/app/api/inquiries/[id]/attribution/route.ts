import { authed, json, readJson } from "@/server/http";
import { overrideAttribution } from "@/server/inquiries/service";

/** POST /api/inquiries/:id/attribution {storeId: string|null, reason} — ADMIN exception; 409 PAYEE_FROZEN after contract confirmation → detail */
export const POST = authed<{ id: string }>({ action: "inquiry:attribution_override" }, async ({ req, params, user, ip }) =>
  json(await overrideAttribution(user, params.id, await readJson(req), ip)),
);
