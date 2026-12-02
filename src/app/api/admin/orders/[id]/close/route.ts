import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { closeOrder } from "@/server/commerce/orders";

/** POST /api/admin/orders/:id/close — ADMIN: FULFILLED → CLOSED */
export const POST = authed<{ id: string }>({ action: "orders:manage" }, async ({ params, user, ip }) => json(await closeOrder(getDb(), user, params.id, ip)));
