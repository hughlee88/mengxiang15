import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { markCommissionPaid } from "@/server/travel/bookings";

/** POST /api/admin/travel-bookings/:id/commission-paid {paidOn, amount, method, reference?} — ADMIN: 여행사 수수료 수령 기록 (전액) */
export const POST = authed<{ id: string }>({ action: "travel_booking:supervise" }, async ({ req, params, user, ip }) => json(await markCommissionPaid(getDb(), user, params.id, await readJson(req), ip)));
