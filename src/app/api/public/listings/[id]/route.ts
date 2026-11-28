import { DEFAULT_LANG, isApiLang } from "@/lib/lang";
import { json, open } from "@/server/http";
import { getPublicListing } from "@/server/listings/service";

/** GET /api/public/listings/:id?lang= — customer detail */
export const GET = open<{ id: string }>(async ({ req, params }) => {
  const l = req.nextUrl.searchParams.get("lang");
  return json(await getPublicListing(params.id, isApiLang(l) ? l : DEFAULT_LANG));
});
