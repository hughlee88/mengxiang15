import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { bulkSetPurchaseCosts, listItemsWithoutCost } from "@/server/commerce/purchase-bulk";

/** GET /api/admin/shop-suppliers/purchase-costs — ADMIN: platform shop items without 매입처·매입가 (+ supplier choices) */
export const GET = authed({ action: "supplier:manage" }, async ({ user }) => json(await listItemsWithoutCost(getDb(), user)));

/**
 * POST /api/admin/shop-suppliers/purchase-costs {rows: [{itemId, purchaseSource, shopSupplierId?, unitCost, updatedAt}]}
 * — ADMIN: 매입가 일괄 입력, all-or-nothing (400 BULK_INVALID with details.rows[] when any row is invalid). Audited per item.
 */
export const POST = authed({ action: "supplier:manage" }, async ({ req, user, ip }) => json(await bulkSetPurchaseCosts(getDb(), user, await readJson(req), ip)));
