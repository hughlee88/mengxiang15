import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { myOrders } from "@/server/commerce/me";

/** GET /api/me/orders?lang= — CUSTOMER: own orders */
export const GET = authed({ action: "me:history" }, async ({ req, user }) => json(await myOrders(getDb(), user, Object.fromEntries(req.nextUrl.searchParams))));
