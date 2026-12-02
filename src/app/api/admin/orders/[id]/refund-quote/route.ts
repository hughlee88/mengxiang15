import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { refundQuote } from "@/server/commerce/orders";
import { optionalJson } from "@/server/commerce/http";

/** POST /api/admin/orders/:id/refund-quote {requestedAt?, unopened?} — ADMIN: refund a cancellation would give (no write) */
export const POST = authed<{ id: string }>({ action: "orders:manage" }, async ({ req, params }) => json(await refundQuote(getDb(), params.id, await optionalJson(req))));
