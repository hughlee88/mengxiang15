import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { payPayout } from "@/server/settlement/payouts";

/** POST /api/admin/payouts/:id/pay {paidAt, bankRef, memo?} — ADMIN: PENDING → PAID (final). 409 PAYOUT_ALREADY_PAID */
export const POST = authed<{ id: string }>({ action: "settlement:manage" }, async ({ req, params, user, ip }) =>
  json(await payPayout(getDb(), params.id, await readJson(req), user, ip)),
);
