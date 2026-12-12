import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { getSellerAccount, putSellerAccount } from "@/server/commerce/suppliers";

/** GET /api/admin/shop-sellers/:id/account — ADMIN: the direct seller's settlement account (PII read logged) */
export const GET = authed<{ id: string }>({ action: "supplier:manage" }, async ({ params, user, ip }) => json(await getSellerAccount(getDb(), user, params.id, ip)));

/** PUT /api/admin/shop-sellers/:id/account {bankName, bankAccount, accountHolder, bizRegNo} — ADMIN (audited) */
export const PUT = authed<{ id: string }>({ action: "supplier:manage" }, async ({ req, params, user, ip }) => json(await putSellerAccount(getDb(), user, params.id, await readJson(req), ip)));
