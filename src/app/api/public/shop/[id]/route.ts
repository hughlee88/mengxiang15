import { json, open } from "@/server/http";
import { getPublicContent } from "@/server/content/public";

/** GET /api/public/shop/:id?lang — approved only (404 otherwise); no seller / staff fields */
export const GET = open<{ id: string }>(async ({ req, params }) => json(await getPublicContent("SHOP_ITEM", params.id, req.nextUrl.searchParams.get("lang"))));
