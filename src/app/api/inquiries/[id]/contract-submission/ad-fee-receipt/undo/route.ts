import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { undoAdFeeReceipt } from "@/server/settlement/ad-fee";

/** POST /api/inquiries/:id/contract-submission/ad-fee-receipt/undo {receiptId, reason} — ADMIN: deletes one receipt; 409 PAYOUT_LOCKED once a share is in a payout. */
export const POST = authed<{ id: string }>({ action: "settlement:manage" }, async ({ req, params, user, ip }) =>
  json(await undoAdFeeReceipt(getDb(), user, params.id, await readJson(req), ip)),
);
