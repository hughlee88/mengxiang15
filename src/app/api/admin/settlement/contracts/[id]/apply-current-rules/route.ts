import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { applyCurrentRulesToContract } from "@/server/settlement/contracts";
import { adminSettlementContract } from "@/server/settlement/reports";
import { reasonBodySchema } from "@/server/settlement/schemas";

/**
 * POST /api/admin/settlement/contracts/:id/apply-current-rules {reason} — ADMIN: records the CURRENT version's split
 * rows as this contract's override (snapshot unchanged) and rebuilds the shares. 409 RULES_MISSING_IN_CURRENT / PAYOUT_LOCKED
 */
export const POST = authed<{ id: string }>({ action: "settlement:manage" }, async ({ req, params, user, ip }) => {
  const b = reasonBodySchema.parse(await readJson(req));
  const r = await applyCurrentRulesToContract(getDb(), params.id, b.reason, user, ip);
  return json({ contract: await adminSettlementContract(getDb(), user, params.id), warnings: r.warnings });
});
