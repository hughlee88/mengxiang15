import { json, open } from "@/server/http";
import { COOKIES } from "@/server/config";
import { getStoreCandidates } from "@/server/inquiries/service";
import { isVisitorId } from "@/server/tracking/scan";

/**
 * GET /api/public/inquiries/store-candidates → { candidates: [{id, code, name, photoUrl, lastScannedAt}], mode: "NONE"|"AUTO"|"CHOICE",
 * consentVersion, stayDaysPerMonth }. mode CHOICE → the form must show the stores (no default) and send chosenStoreId.
 */
export const GET = open(async ({ req, user }) => {
  const vid = req.cookies.get(COOKIES.visitor)?.value;
  return json(await getStoreCandidates({ visitorId: isVisitorId(vid) ? vid : null, userId: user?.role === "CUSTOMER" ? user.id : null }));
});
