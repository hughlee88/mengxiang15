import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { setContractOverride } from "@/server/settlement/contracts";
import { adminSettlementContract } from "@/server/settlement/reports";
import { contractOverrideBodySchema } from "@/server/settlement/schemas";

/**
 * POST /api/admin/settlement/contracts/:id/override {override: {splits[], feeAmounts?} | null, reason} — ADMIN:
 * 계약 건별 예외 (null clears it). Fees / shares are rebuilt; 409 PAYOUT_LOCKED once a share is in a payout.
 */
export const POST = authed<{ id: string }>({ action: "settlement:manage" }, async ({ req, params, user, ip }) => {
  const b = contractOverrideBodySchema.parse(await readJson(req));
  const r = await setContractOverride(getDb(), params.id, b.override ?? null, b.reason, user, ip);
  return json({ contract: await adminSettlementContract(getDb(), user, params.id), warnings: r.warnings });
});
