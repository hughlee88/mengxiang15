import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { closeMonth } from "@/server/settlement/payouts";

/** POST /api/admin/settlement/close {month: "YYYY-MM", reopen?: boolean} — ADMIN: monthly closing → payouts. 409 MONTH_ALREADY_CLOSED / MONTH_NOT_ENDED */
export const POST = authed({ action: "settlement:manage" }, async ({ req, user, ip }) => json(await closeMonth(getDb(), await readJson(req), user, ip)));
