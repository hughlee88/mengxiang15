import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { commerceMonthOverview } from "@/server/commerce/settlement";

/** GET /api/admin/commerce/settlement?month=YYYY-MM — ADMIN: supplier statements (stored, or PREVIEW while open) + payouts */
export const GET = authed({ action: "orders:manage" }, async ({ req }) => json(await commerceMonthOverview(getDb(), Object.fromEntries(req.nextUrl.searchParams))));
