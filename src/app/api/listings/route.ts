import { z } from "zod";
import { authed, json, readJson } from "@/server/http";
import { createListing, listListings } from "@/server/listings/service";

const q = z.object({
  sec: z.enum(["rent", "estate"]).optional(),
  status: z.enum(["draft", "pending", "approved", "hidden", "contracted"]).optional(),
  officeId: z.string().max(40).optional(),
  /** listing number ("R-00012", "r12", "12") or title substring */
  q: z.string().max(100).optional(),
  /** "todo" = 번역 검수 대기: the zh-CN translation is missing, not yet published, or stale (Korean changed since) */
  zh: z.enum(["todo"]).optional(),
  take: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().max(40).optional(),
});

/** GET /api/listings[?q=] — staff list (ADMIN all, BROKER own office, INTERPRETER non-draft) */
export const GET = authed({ action: "listing:read" }, async ({ req, user }) => {
  const query = q.parse(Object.fromEntries(req.nextUrl.searchParams));
  return json(await listListings(user, query));
});

/** POST /api/listings — BROKER creates a draft for own office */
export const POST = authed({ action: "listing:create" }, async ({ req, user, ip }) => {
  return json(await createListing(user, await readJson(req), ip), { status: 201 });
});
