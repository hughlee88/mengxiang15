import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { rejectChange } from "@/server/partner-changes";

/** POST /api/admin/partner-changes/:id/reject {reason} — ADMIN: reject (live data unchanged; the partner sees the reason) */
export const POST = authed<{ id: string }>({ action: "partner_change:review" }, async ({ req, params, user, ip }) => json(await rejectChange(getDb(), user, params.id, await readJson(req), ip)));
