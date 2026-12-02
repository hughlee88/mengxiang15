import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { fulfilOrder } from "@/server/commerce/orders";
import { optionalJson } from "@/server/commerce/http";

/** POST /api/admin/orders/:id/fulfil {fulfilledAt?} — ADMIN: shop received by the customer / travel service done */
export const POST = authed<{ id: string }>({ action: "orders:manage" }, async ({ req, params, user, ip }) => json(await fulfilOrder(getDb(), user, params.id, await optionalJson(req), ip)));
