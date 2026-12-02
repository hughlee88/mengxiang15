import { authed, json } from "@/server/http";
import { adminStoreStats } from "@/server/stores/stats";

/** GET /api/admin/stores/:id/stats?from=YYYY-MM-DD&to=YYYY-MM-DD (KST, inclusive; default this month) — ADMIN, incl. commerce */
export const GET = authed<{ id: string }>({ action: "stats:commerce" }, async ({ req, params, user }) =>
  json(await adminStoreStats(user, params.id, Object.fromEntries(req.nextUrl.searchParams))),
);
