import { after } from "next/server";
import { json, open, readJson } from "@/server/http";
import { limitOrThrow } from "@/server/auth/guard";
import { COOKIES, PUBLIC_LIMITS } from "@/server/config";
import { submitInquiry } from "@/server/inquiries/service";
import { inquiryContactInfo } from "@/server/inquiries/contact";
import { getDb } from "@/server/db";
import { inquiryRef } from "@/lib/inquiry-ref";
import { sendPendingNotifications } from "@/server/notify/service";
import { isVisitorId } from "@/server/tracking/scan";

/**
 * POST /api/public/inquiries — 의향서 제출 (members and non-members). See submitSchema in server/inquiries/service.ts.
 * 201 {duplicate:false, inquiry, ref, contact} | 200 {duplicate:true, …} (same submission within 2 minutes) — ref = short reference
 * number (Q-XXXXXX), contact = official WeChat ID / usual reply minutes / night start hour (src/server/inquiries/contact.ts)
 * kinds: RENT / ESTATE / LAND_REPORT (listingId), SHOP / TOUR / AD (targetId = shop item / travel product / partner;
 * TOUR also date + people), ASK (message), SELL_REQUEST (sell {cat: living, cond, title, price, defect, desc}),
 * FIND_REQUEST (find {cat: luxury|living|beauty, brand, title, qty, code, maxPrice, neededBy, pickup, link, notes}; WeChat ID
 * or phone, ≥ 2 item fields — photos count as one).
 * 422 STAY_TOO_SHORT | PEOPLE_OVER_LIMIT | PEOPLE_OVER_CAPACITY | PEOPLE_UNDER_MIN | STORE_CHOICE_REQUIRED | STORE_CHOICE_INVALID |
 * MOVE_IN_INVALID | DATE_INVALID; 409 CONSENT_VERSION_CHANGED | SOLD_OUT; 404 LISTING_NOT_FOUND | TARGET_NOT_FOUND;
 * 400 LAND_ONLY | DEFECT_REQUIRED | DATE_REQUIRED | TARGET_REQUIRED | CATEGORY_NOT_ALLOWED | CONTACT_REQUIRED | FIND_TOO_FEW |
 * FIND_LINK_INVALID | PHONE_FORMAT | WECHAT_REQUIRED | …; 429 RATE_LIMITED.
 */
export const POST = open(async ({ req, ip, user }) => {
  const vid = req.cookies.get(COOKIES.visitor)?.value;
  const visitorId = isVisitorId(vid) ? vid : null;
  limitOrThrow("inq-ip", ip, PUBLIC_LIMITS.INQUIRY_PER_IP);
  if (visitorId) limitOrThrow("inq-vid", visitorId, PUBLIC_LIMITS.INQUIRY_PER_VISITOR);
  const r = await submitInquiry(await readJson(req), { visitorId, userId: user?.role === "CUSTOMER" ? user.id : null, ip });
  // deliver the new-inquiry notifications right away (the worker would pick them up within its interval anyway)
  if (!r.duplicate) after(() => sendPendingNotifications().catch((e) => console.error("[notify] after-submit send failed", e)));
  const contact = await inquiryContactInfo(getDb()).catch(() => null);
  return json({ ...r, ref: inquiryRef(r.inquiry.id), contact }, { status: r.duplicate ? 200 : 201 });
});
