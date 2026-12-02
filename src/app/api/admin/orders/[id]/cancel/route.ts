import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { cancelOrder } from "@/server/commerce/orders";

/**
 * POST /api/admin/orders/:id/cancel {reason, requestedAt?, unopened?, refund?: {method, refundedAt?, reference?},
 * override?: {refundAmount, reason}, restock?} — ADMIN. 409 NOT_CANCELLABLE (details = quote) / ORDER_ALREADY_CANCELLED,
 * 400 UNOPENED_REQUIRED / REFUND_METHOD_REQUIRED / REFUND_EXCEEDS_PAID
 */
export const POST = authed<{ id: string }>({ action: "orders:manage" }, async ({ req, params, user, ip }) => json(await cancelOrder(getDb(), user, params.id, await readJson(req), ip)));
