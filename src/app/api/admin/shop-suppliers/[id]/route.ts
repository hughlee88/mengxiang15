import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { getSupplier, updateSupplier } from "@/server/commerce/suppliers";

/** GET /api/admin/shop-suppliers/:id — ADMIN: full record (PII read logged) */
export const GET = authed<{ id: string }>({ action: "supplier:manage" }, async ({ params, user, ip }) => json(await getSupplier(getDb(), user, params.id, ip)));

/** PATCH /api/admin/shop-suppliers/:id — ADMIN (audited). Deactivate with {active: false}; suppliers are never deleted. */
export const PATCH = authed<{ id: string }>({ action: "supplier:manage" }, async ({ req, params, user, ip }) => json(await updateSupplier(getDb(), user, params.id, await readJson(req), ip)));
