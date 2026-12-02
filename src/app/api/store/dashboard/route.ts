import { authed, json } from "@/server/http";
import { storeDashboard } from "@/server/stores/stats";

/**
 * GET /api/store/dashboard?from=YYYY-MM-DD&to=YYYY-MM-DD — STORE (own store). Counts for rent / estate / consult only;
 * never shop / travel figures (allow-listed serializer). shares: null until the W4 settlement engine.
 */
export const GET = authed({ action: "store:read_own" }, async ({ req, user }) => json(await storeDashboard(user, Object.fromEntries(req.nextUrl.searchParams))));
