import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { createPartnerInvoice, listPartnerInvoices } from "@/server/commerce/partner-invoices";

/** GET /api/admin/partner-invoices?month&partnerId&status — ADMIN */
export const GET = authed({ action: "orders:manage" }, async ({ req }) => json(await listPartnerInvoices(getDb(), Object.fromEntries(req.nextUrl.searchParams))));

/** POST /api/admin/partner-invoices {partnerId, month, amount, memo?} — ADMIN: monthly fixed ad fee. 409 INVOICE_EXISTS */
export const POST = authed({ action: "orders:manage" }, async ({ req, user, ip }) => json(await createPartnerInvoice(getDb(), user, await readJson(req), ip), { status: 201 }));
