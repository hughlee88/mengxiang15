import { json, open } from "@/server/http";
import { getPublicContent } from "@/server/content/public";

/** GET /api/public/partners/:id?lang — approved only (404 otherwise); no seller / staff fields */
export const GET = open<{ id: string }>(async ({ req, params }) => json(await getPublicContent("PARTNER", params.id, req.nextUrl.searchParams.get("lang"))));
