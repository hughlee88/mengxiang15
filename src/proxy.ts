import { after, NextResponse, type NextRequest } from "next/server";
import { COOKIES, PUBLIC_LIMITS, secureCookies } from "@/server/config";
import { trialRobotsHeader } from "@/server/trial";
import { rateLimit } from "@/server/auth/rate-limit";
import { isBotUserAgent, isPrefetch } from "@/server/tracking/bots";
import { isVisitorId, newVisitorId, recordScanSafe } from "@/server/tracking/scan";

/**
 * Proxy (Next 16 replacement for middleware; runs in the Node.js runtime). Deliberately small:
 *  - assigns an anonymous visitor id cookie (m15_vid) on page requests, used for QR attribution
 *  - QR links are `${APP_ORIGIN}/?s=<store code>`: any page URL with `s` is redirected to the same URL WITHOUT `s`
 *    (other params kept), and the scan is written AFTER the response via `after()` — the redirect never waits for the DB.
 *    Bots, prefetches and non-GET requests are not recorded; the store must be ACTIVE (checked in recordScan).
 *  - redirects "/" to the default customer locale "/zh-CN"
 *  - TRIAL_MODE=1 (src/server/trial.ts): adds X-Robots-Tag: noindex, nofollow to every page
 * Authorization is NOT done here — every API route handler checks session/role/ownership itself.
 * /api is excluded from the matcher: proxy buffers request bodies (10MB default), which would truncate uploads.
 */
export function proxy(request: NextRequest) {
  const url = request.nextUrl;
  const existing = request.cookies.get(COOKIES.visitor)?.value;
  const visitorId = isVisitorId(existing) ? existing : newVisitorId();

  let res: NextResponse;
  const hasStoreParam = url.searchParams.has("s");
  if (hasStoreParam || url.pathname === "/") {
    const next = url.clone();
    next.searchParams.delete("s");
    if (next.pathname === "/") next.pathname = "/zh-CN";
    res = NextResponse.redirect(next, 307);
    const code = url.searchParams.get("s");
    const ua = request.headers.get("user-agent");
    if (code && request.method === "GET" && !isPrefetch(request.headers) && !isBotUserAgent(ua)) {
      const ip = (request.headers.get("x-forwarded-for")?.split(",")[0] ?? request.headers.get("x-real-ip") ?? "").trim() || null;
      if (rateLimit(`scan:${ip ?? visitorId}`, PUBLIC_LIMITS.SCAN_PER_IP).ok) {
        const sessionToken = request.cookies.get(COOKIES.session)?.value ?? null;
        after(() => recordScanSafe({ code, visitorId, sessionToken, ip, ua }));
      }
    }
  } else {
    res = NextResponse.next();
  }
  // 시험 운영 (TRIAL_MODE=1): never let a search engine index the trial
  const robots = trialRobotsHeader();
  if (robots) res.headers.set("X-Robots-Tag", robots);
  if (existing !== visitorId) {
    res.cookies.set(COOKIES.visitor, visitorId, {
      httpOnly: true,
      secure: secureCookies(),
      sameSite: "lax",
      path: "/",
      maxAge: 400 * 24 * 3600,
    });
  }
  return res;
}

export const config = {
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|jpeg|webp|svg|mp4|ico|txt|xml)$).*)"],
};
