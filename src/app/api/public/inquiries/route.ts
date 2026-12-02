import { after } from "next/server";
import { json, open, readJson } from "@/server/http";
import { limitOrThrow } from "@/server/auth/guard";
import { COOKIES, PUBLIC_LIMITS } from "@/server/config";
import { submitInquiry } from "@/server/inquiries/service";
import { sendPendingNotifications } from "@/server/notify/service";
import { isVisitorId } from "@/server/tracking/scan";

/**
 * POST /api/public/inquiries — 의향서 제출 (members and non-members). See submitSchema in server/inquiries/service.ts.
 * 201 {duplicate:false, inquiry} | 200 {duplicate:true, inquiry} (same submission within 2 minutes)
 * 422 STAY_TOO_SHORT | PEOPLE_OVER_LIMIT | STORE_CHOICE_REQUIRED | STORE_CHOICE_INVALID | MOVE_IN_INVALID; 409 CONSENT_VERSION_CHANGED;
 * 404 LISTING_NOT_FOUND; 429 RATE_LIMITED.
 */
export const POST = open(async ({ req, ip, user }) => {
  const vid = req.cookies.get(COOKIES.visitor)?.value;
  const visitorId = isVisitorId(vid) ? vid : null;
  limitOrThrow("inq-ip", ip, PUBLIC_LIMITS.INQUIRY_PER_IP);
  if (visitorId) limitOrThrow("inq-vid", visitorId, PUBLIC_LIMITS.INQUIRY_PER_VISITOR);
  const r = await submitInquiry(await readJson(req), { visitorId, userId: user?.role === "CUSTOMER" ? user.id : null, ip });
  // deliver the new-inquiry notifications right away (the worker would pick them up within its interval anyway)
  if (!r.duplicate) after(() => sendPendingNotifications().catch((e) => console.error("[notify] after-submit send failed", e)));
  return json(r, { status: r.duplicate ? 200 : 201 });
});
