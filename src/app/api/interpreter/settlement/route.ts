import { getDb } from "@/server/db";
import { authed, forbidden, json } from "@/server/http";
import { ownSettlement } from "@/server/settlement/reports";

/** GET /api/interpreter/settlement?from=YYYY-MM-DD&to=YYYY-MM-DD — own fee shares only (real estate; never shop / travel). Account from the session. */
export const GET = authed({ action: "settlement:read_own" }, async ({ req, user }) => {
  if (user.role !== "INTERPRETER") throw forbidden();
  return json(await ownSettlement(getDb(), user, Object.fromEntries(req.nextUrl.searchParams)));
});
