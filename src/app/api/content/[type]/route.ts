import { authed, json, readJson } from "@/server/http";
import { createContent, listContent, parseContentListQuery, parseContentType } from "@/server/content/service";

type P = { type: string };

/**
 * GET /api/content/:type (type: shop-items | tours | travel-products | partners) ?status&q&cat&agencyId&take&cursor
 * Staff list, scoped: ADMIN all; SELLER own shop items; AGENCY own tours / travel products; ADVERTISER own partner page;
 * INTERPRETER non-draft (translation). → { items: ContentRow[], nextCursor }
 */
export const GET = authed<P>({ action: "content:read" }, async ({ req, params, user }) =>
  json(await listContent(user, parseContentType(params.type), parseContentListQuery(req.nextUrl.searchParams))),
);

/**
 * POST /api/content/:type — ADMIN (any type), SELLER (shop-items), AGENCY (tours, travel-products). Partners: ADMIN only.
 * 201 { item: StaffContent, warnings: string[] } (warnings: TEMPLATE_FIXED_EXCEEDS_PRICE from the fee-split template copy)
 */
export const POST = authed<P>({}, async ({ req, params, user, ip }) =>
  json(await createContent(user, parseContentType(params.type), await readJson(req), ip), { status: 201 }),
);
