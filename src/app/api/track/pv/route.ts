import { ApiError, open } from "@/server/http";
import { rateLimit } from "@/server/auth/rate-limit";
import { COOKIES, PUBLIC_LIMITS } from "@/server/config";
import { isPrefetch } from "@/server/tracking/bots";
import { recordPageView } from "@/server/tracking/pageview";
import { isVisitorId } from "@/server/tracking/scan";

/**
 * POST /api/track/pv — page-view beacon {path, lang?, referrer?}. Accepts application/json or text/plain
 * (navigator.sendBeacon). Always 204 (bots / prefetches / over-limit are dropped silently).
 */
export const POST = open(async ({ req, ip, ua, user }) => {
  const none = () => new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  if (isPrefetch(req.headers)) return none();
  const raw = req.cookies.get(COOKIES.visitor)?.value ?? null;
  const vid = isVisitorId(raw) ? raw : null;
  // Per visitor AND per IP: a forged random cookie per request must not lift the limit.
  if (!rateLimit(`pv:${vid ?? ip}`, PUBLIC_LIMITS.PAGE_VIEW).ok) return none();
  if (!rateLimit(`pv-ip:${ip}`, PUBLIC_LIMITS.PAGE_VIEW_IP).ok) return none();
  if (Number(req.headers.get("content-length") ?? "0") > 4000) throw new ApiError(413, "TOO_LARGE", "too large");
  const text = await req.text();
  if (text.length > 4000) throw new ApiError(413, "TOO_LARGE", "too large");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new ApiError(400, "BAD_JSON", "JSON 형식이 올바르지 않습니다.");
  }
  await recordPageView({ body, visitorId: vid, userId: user?.role === "CUSTOMER" ? user.id : null, ua, ownHost: req.headers.get("x-forwarded-host") ?? req.headers.get("host") });
  return none();
});
