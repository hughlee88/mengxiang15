import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { createFeeRuleVersionFromBody, feeRulesOverview } from "@/server/settlement/fee-rules";

/** GET /api/admin/fee-rules — { current, versions[], partyTypes[] } (real-estate fee rules). ADMIN */
export const GET = authed({ action: "feerules:read" }, async () => json(await feeRulesOverview(getDb())));

/**
 * POST /api/admin/fee-rules — full content of the NEW version + reason (+ effectiveFrom). Versions are immutable;
 * this always creates version max+1. 201 { ...version, warnings[] }. ADMIN, audited
 */
export const POST = authed({ action: "feerules:write" }, async ({ req, user, ip }) =>
  json(await createFeeRuleVersionFromBody(getDb(), await readJson(req), user, ip), { status: 201 }),
);
