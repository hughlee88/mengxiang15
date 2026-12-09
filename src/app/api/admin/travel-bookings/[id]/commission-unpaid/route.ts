import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { unmarkCommissionPaid } from "@/server/travel/bookings";

/** POST /api/admin/travel-bookings/:id/commission-unpaid {reason} — ADMIN: undo a wrong commission payment record */
export const POST = authed<{ id: string }>({ action: "travel_booking:supervise" }, async ({ req, params, user, ip }) => json(await unmarkCommissionPaid(getDb(), user, params.id, await readJson(req), ip)));
