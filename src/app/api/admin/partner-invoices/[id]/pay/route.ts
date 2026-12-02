import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { payPartnerInvoice } from "@/server/commerce/partner-invoices";

/** POST /api/admin/partner-invoices/:id/pay {paidAt, method, reference?} — ADMIN: ISSUED → PAID */
export const POST = authed<{ id: string }>({ action: "orders:manage" }, async ({ req, params, user, ip }) => json(await payPartnerInvoice(getDb(), user, params.id, await readJson(req), ip)));
