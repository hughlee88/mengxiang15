import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { recordCommissionReceipt } from "@/server/travel/bookings";

/** POST /api/admin/travel-bookings/:id/commission-receipts {receivedOn, amount, method, memo?} — ADMIN: 여행사 수수료 입금 기록 (일부 입금 가능) */
export const POST = authed<{ id: string }>({ action: "travel_booking:supervise" }, async ({ req, params, user, ip }) => json(await recordCommissionReceipt(getDb(), user, params.id, await readJson(req), ip)));
