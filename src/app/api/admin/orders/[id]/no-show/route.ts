import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { noShowOrder } from "@/server/commerce/orders";
import { optionalJson } from "@/server/commerce/http";

/** POST /api/admin/orders/:id/no-show {note?} — ADMIN: travel no-show (no refund; settles in the service date's month) */
export const POST = authed<{ id: string }>({ action: "orders:manage" }, async ({ req, params, user, ip }) => json(await noShowOrder(getDb(), user, params.id, await optionalJson(req), ip)));
