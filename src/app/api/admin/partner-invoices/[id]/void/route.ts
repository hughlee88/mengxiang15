import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { voidPartnerInvoice } from "@/server/commerce/partner-invoices";

/** POST /api/admin/partner-invoices/:id/void {reason} — ADMIN: ISSUED → VOID */
export const POST = authed<{ id: string }>({ action: "orders:manage" }, async ({ req, params, user, ip }) => json(await voidPartnerInvoice(getDb(), user, params.id, await readJson(req), ip)));
