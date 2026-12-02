import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { adminSettlementContracts } from "@/server/settlement/reports";

/** GET /api/admin/settlement/contracts?from&to&officeId&storeId&dateField=basis|contract|payment — ADMIN (건별 정산) */
export const GET = authed({ action: "settlement:manage" }, async ({ req, user }) =>
  json(await adminSettlementContracts(getDb(), user, Object.fromEntries(req.nextUrl.searchParams))),
);
