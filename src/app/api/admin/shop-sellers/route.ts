import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { listSellers } from "@/server/commerce/suppliers";

/** GET /api/admin/shop-sellers — ADMIN: 직접 판매자 (SELLER accounts) with items count, platform fee of their items, sales this month */
export const GET = authed({ action: "supplier:manage" }, async ({ user }) => json(await listSellers(getDb(), user)));
