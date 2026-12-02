import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { confirmPayment } from "@/server/commerce/orders";

/** POST /api/admin/orders/:id/confirm-payment {method, amount, paidAt, reference?} — ADMIN 결제 확인. 409 OUT_OF_STOCK / ORDER_NOT_PENDING_PAYMENT, 400 PAID_AMOUNT_MISMATCH */
export const POST = authed<{ id: string }>({ action: "orders:manage" }, async ({ req, params, user, ip }) => json(await confirmPayment(getDb(), user, params.id, await readJson(req), ip)));
