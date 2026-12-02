import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { createOrder, listOrders } from "@/server/commerce/orders";

/** GET /api/admin/orders?status&kind&sellerType&sellerId&storeId&inquiryId&q&from&to&dateField=created|paid — ADMIN (건별) */
export const GET = authed({ action: "orders:manage" }, async ({ req }) => json(await listOrders(getDb(), Object.fromEntries(req.nextUrl.searchParams))));

/** POST /api/admin/orders {inquiryId? | kind+itemId, qty, unitPrice?, priceNote?, serviceDate?, userId?, storeId?, memo?} — ADMIN → 201 {order, warnings} */
export const POST = authed({ action: "orders:manage" }, async ({ req, user, ip }) => json(await createOrder(getDb(), user, await readJson(req), ip), { status: 201 }));
