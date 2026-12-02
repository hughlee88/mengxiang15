import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { supplierOwnSettlement } from "@/server/commerce/own";

/** GET /api/seller/settlement?from=YYYY-MM-DD&to=YYYY-MM-DD — SELLER / AGENCY / ADVERTISER own commerce settlement (account from the session; no customer data) */
export const GET = authed({ action: "commerce:settlement_own" }, async ({ req, user }) => json(await supplierOwnSettlement(getDb(), user, Object.fromEntries(req.nextUrl.searchParams))));
