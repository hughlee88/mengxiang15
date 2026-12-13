import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { voidCommissionReceipt } from "@/server/travel/bookings";

/** POST /api/admin/travel-bookings/:id/commission-receipts/void {receiptId, reason} — ADMIN: 잘못된 수수료 입금 기록 취소 */
export const POST = authed<{ id: string }>({ action: "travel_booking:supervise" }, async ({ req, params, user, ip }) => json(await voidCommissionReceipt(getDb(), user, params.id, await readJson(req), ip)));
