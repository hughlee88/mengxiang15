import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { deriveFeeRuleVersionFromBody } from "@/server/settlement/fee-rules";

/**
 * POST /api/admin/fee-rules/derive {from?, changes: {splitGroups?, bracketGroups?, rentFormula?, rounding?,
 * remainderPartyTypeId?, officetelMaxAreaM2?, note?}, reason, effectiveFrom?} — new version = base (default: in force)
 * + changes (groups replaced whole). 201 { ...version, warnings[] }. ADMIN, audited
 */
export const POST = authed({ action: "feerules:write" }, async ({ req, user, ip }) =>
  json(await deriveFeeRuleVersionFromBody(getDb(), await readJson(req), user, ip), { status: 201 }),
);
