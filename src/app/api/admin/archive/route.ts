import { z } from "zod";
import { authed, json } from "@/server/http";
import { archiveOverview } from "@/server/raw/archive";

const query = z.object({
  /** listing number (R-00012) or id */
  listing: z.string().max(100).optional(),
  /** upload date range (KST, YYYY-MM-DD, inclusive) */
  from: z.string().max(10).optional(),
  to: z.string().max(10).optional(),
});

/** GET /api/admin/archive[?listing=&from=&to=] — 원본 보관: eligible originals by listing, totals, recent batches (ADMIN) */
export const GET = authed({ action: "archive:manage" }, async ({ req, user }) => {
  const q = query.parse(Object.fromEntries(req.nextUrl.searchParams));
  return json(await archiveOverview(user, { listing: q.listing || null, from: q.from || null, to: q.to || null }));
});
