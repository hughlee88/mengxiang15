import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { listChangeRequests } from "@/server/partner-changes";

/** GET /api/admin/partner-changes?status=PENDING|DONE — ADMIN: 거래처 변경 요청 (account numbers masked) */
export const GET = authed({ action: "partner_change:review" }, async ({ req, user, ip }) =>
  json(await listChangeRequests(getDb(), user, { status: req.nextUrl.searchParams.get("status") ?? undefined }, ip)),
);
