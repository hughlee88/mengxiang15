import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { commerceSummary } from "@/server/commerce/settlement";

/** GET /api/admin/commerce/settlement/summary?groupBy=month|supplier&from=YYYY-MM&to=YYYY-MM — ADMIN (기간별 / 업체별) */
export const GET = authed({ action: "orders:manage" }, async ({ req, user }) => json(await commerceSummary(getDb(), user, Object.fromEntries(req.nextUrl.searchParams))));
