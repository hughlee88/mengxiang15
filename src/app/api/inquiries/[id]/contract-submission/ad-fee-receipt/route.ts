import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { recordAdFeeReceipt } from "@/server/settlement/ad-fee";

/**
 * POST /api/inquiries/:id/contract-submission/ad-fee-receipt {receivedOn: YYYY-MM-DD (KST), amount, method, reference?} —
 * ADMIN: one 광고료 payment (partial payments allowed; Σ ≤ ad fee + VAT). The ad-fee shares become payable once fully paid,
 * in the month of the receipt that completed the total.
 */
export const POST = authed<{ id: string }>({ action: "settlement:manage" }, async ({ req, params, user, ip }) =>
  json(await recordAdFeeReceipt(getDb(), user, params.id, await readJson(req), ip)),
);
