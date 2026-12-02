import { json, open } from "@/server/http";
import { getPublicContent } from "@/server/content/public";

/** GET /api/public/travel-products/:id?lang — approved only (404 otherwise); no seller / staff fields */
export const GET = open<{ id: string }>(async ({ req, params }) => json(await getPublicContent("TRAVEL_PRODUCT", params.id, req.nextUrl.searchParams.get("lang"))));
