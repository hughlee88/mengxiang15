import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { parseOwnerType, productSplitOverview, putProductSplit } from "@/server/settlement/product-fee-splits";

type P = { ownerType: string; ownerId: string };

/**
 * GET /api/products/:ownerType/:ownerId/fee-split (ownerType: SHOP_ITEM|TRAVEL_PRODUCT|PARTNER, or kebab-case)
 * ADMIN: current + all versions incl. payee accounts. Owning SELLER/AGENCY/ADVERTISER: current only, read-only,
 * no accounts. Everyone else (STORE included): 403. Foreign products: 404.
 */
export const GET = authed<P>({}, async ({ params, user }) =>
  json(await productSplitOverview(getDb(), user, parseOwnerType(params.ownerType), params.ownerId)),
);

/** PUT /api/products/:ownerType/:ownerId/fee-split { rows[], reason, effectiveFrom? } — ADMIN only, new version, audited */
export const PUT = authed<P>({ action: "feesplit:write" }, async ({ req, params, user, ip }) =>
  json(await putProductSplit(getDb(), user, parseOwnerType(params.ownerType), params.ownerId, await readJson(req), ip), { status: 201 }),
);
