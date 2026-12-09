import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { createSupplier, listSuppliers } from "@/server/commerce/suppliers";

/** GET /api/admin/shop-suppliers — ADMIN: 상품 공급자 list (contact masked) + items / payable this month */
export const GET = authed({ action: "supplier:manage" }, async ({ user }) => json(await listSuppliers(getDb(), user)));

/** POST /api/admin/shop-suppliers {name, bizRegNo?, contactName?, phone?, email?, bankMemo?, memo?, active?} → 201 full view (audited, PII read logged) */
export const POST = authed({ action: "supplier:manage" }, async ({ req, user, ip }) => json(await createSupplier(getDb(), user, await readJson(req), ip), { status: 201 }));
