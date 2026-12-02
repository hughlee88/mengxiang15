import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { adminStats } from "@/server/stats/admin";

/**
 * GET /api/admin/stats?granularity=month|year&from=YYYY-MM&to=YYYY-MM&n=50 — ADMIN (`stats:read`), KST buckets.
 * 404 FEATURE_DISABLED while the feature flag `stats` is off. See src/server/stats/admin.ts.
 */
export const GET = authed({ action: "stats:read" }, async ({ req, user }) =>
  json(await adminStats(getDb(), user, Object.fromEntries(req.nextUrl.searchParams))),
);
