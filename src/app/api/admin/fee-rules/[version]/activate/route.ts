import { getDb } from "@/server/db";
import { authed, json, notFound, readJson } from "@/server/http";
import { activateFeeRuleVersion } from "@/server/settlement/fee-rules";

/**
 * POST /api/admin/fee-rules/:version/activate {reason, effectiveFrom?} — ADMIN: apply a DRAFT version (in force from
 * effectiveFrom, default now; never retroactive). 409 NOT_DRAFT / DRAFT_OUTDATED. Audited.
 */
export const POST = authed<{ version: string }>({ action: "feerules:write" }, async ({ req, params, user, ip }) => {
  if (!/^\d{1,9}$/.test(params.version)) throw notFound();
  return json(await activateFeeRuleVersion(getDb(), Number(params.version), await readJson(req), user, ip));
});
