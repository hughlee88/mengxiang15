import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { lookupCustomers } from "@/server/commerce/customer-lookup";

/** GET /api/admin/customers/lookup?q=<위챗 ID 또는 이름> — 주문 만들기의 고객 찾기 (ADMIN; PII-logged) */
export const GET = authed({ action: "orders:manage" }, async ({ req, user, ip }) => json(await lookupCustomers(getDb(), user, Object.fromEntries(req.nextUrl.searchParams), ip)));
