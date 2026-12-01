import { authed, json } from "@/server/http";
import { getListingByNo } from "@/server/listings/service";

/** GET /api/listings/by-no/:listingNo — staff detail by 물건 번호 (lenient: R-00012 / r12). Same rules as GET /api/listings/:id. */
export const GET = authed<{ listingNo: string }>({ action: "listing:read" }, async ({ params, user }) =>
  json(await getListingByNo(user, params.listingNo)),
);
