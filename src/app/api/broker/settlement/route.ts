import { getDb } from "@/server/db";
import { authed, forbidden, json } from "@/server/http";
import { brokerAdFees } from "@/server/settlement/ad-fee";
import { ownQuery, ownSettlement } from "@/server/settlement/reports";

/**
 * GET /api/broker/settlement?from=YYYY-MM-DD&to=YYYY-MM-DD — the office's 광고료 per contract (owner decision 2026-12-12)
 * + `legacy`: the office's own fee shares of contracts confirmed under the old split model (null when there are none).
 * Real estate only; account from the session; never other offices / QR store / interpreter shares.
 */
export const GET = authed({ action: "settlement:read_own" }, async ({ req, user }) => {
  if (user.role !== "BROKER") throw forbidden();
  const q = ownQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
  const db = getDb();
  const legacy = await ownSettlement(db, user, q);
  return json({ ...(await brokerAdFees(db, user, q)), legacy: legacy.items.length ? legacy : null });
});
