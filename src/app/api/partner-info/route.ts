import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { cancelOwnChange, getOwnPartnerInfo, submitOwnChange } from "@/server/partner-changes";

/** GET /api/partner-info — STORE / BROKER / AGENCY / SELLER: own business info + payout account (masked) + change request */
export const GET = authed({ action: "partner_info:request_own" }, async ({ user }) => json(await getOwnPartnerInfo(getDb(), user)));

/** PUT /api/partner-info {changes} — request a change of the own info (applied only when ADMIN approves) */
export const PUT = authed({ action: "partner_info:request_own" }, async ({ req, user, ip }) => json(await submitOwnChange(getDb(), user, await readJson(req), ip)));

/** DELETE /api/partner-info — cancel the own pending change request */
export const DELETE = authed({ action: "partner_info:request_own" }, async ({ user, ip }) => json(await cancelOwnChange(getDb(), user, ip)));
