import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { adminSettlementSummary } from "@/server/settlement/reports";

/** GET /api/admin/settlement/summary?groupBy=month|party|account&from&to — ADMIN (기간별 / 업체별) */
export const GET = authed({ action: "settlement:manage" }, async ({ req, user }) =>
  json(await adminSettlementSummary(getDb(), user, Object.fromEntries(req.nextUrl.searchParams))),
);
