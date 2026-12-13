import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { listSellers, registerSeller } from "@/server/commerce/suppliers";

/** GET /api/admin/shop-sellers — ADMIN: 직접 판매자 (SELLER accounts) with items count, platform fee of their items, sales this month */
export const GET = authed({ action: "supplier:manage" }, async ({ user }) => json(await listSellers(getDb(), user)));

/** POST /api/admin/shop-sellers {name, email, password, phone?, account?: {bankName, bankAccount, accountHolder, bizRegNo}} — ADMIN: 판매자 등록 (login account + settlement account; audited) → 201 */
export const POST = authed({ action: "supplier:manage" }, async ({ req, user, ip }) => json(await registerSeller(getDb(), user, await readJson(req), ip), { status: 201 }));
