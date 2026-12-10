import { authed, json } from "@/server/http";
import { getDb } from "@/server/db";
import { getPartnerImpact } from "@/server/partner-status";

/**
 * GET /api/admin/partner-impact?kind=agency|office|supplier&id= — ADMIN: what 거래 중단 of the partner would do now
 * (active staff accounts suspended, approved items hidden from customers). Counts only, no personal data.
 */
export const GET = authed({}, async ({ req, user }) => {
  const sp = req.nextUrl.searchParams;
  return json(await getPartnerImpact(getDb(), user, { kind: sp.get("kind"), id: sp.get("id") }));
});
