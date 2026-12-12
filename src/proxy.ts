import { after, NextResponse, type NextRequest } from "next/server";
import { COOKIES, PUBLIC_LIMITS, secureCookies } from "@/server/config";
import { trialRobotsHeader } from "@/server/trial";
import { rateLimit } from "@/server/auth/rate-limit";
import { isBotUserAgent, isPrefetch } from "@/server/tracking/bots";
import { isVisitorId, newVisitorId, recordScanSafe } from "@/server/tracking/scan";
import { LANG_COOKIE } from "@/lib/install-env";

/** Locale for "/" (QR links, home-screen icon start_url): the m15_lang cookie when it names a customer locale, else zh-CN. */
export function rootLocale(cookie: string | undefined): "zh-CN" | "ko" {
  return cookie === "ko" ? "ko" : "zh-CN";
}

/** "/en/rent" → "/zh-CN/rent"; null when the path is not under the removed English locale. */
export function legacyLocalePath(pathname: string): string | null {
  const m = /^\/en(?=\/|$)/i.exec(pathname);
  return m ? "/zh-CN" + pathname.slice(m[0].length) : null;
}

/**
 * Proxy (Next 16 replacement for middleware; runs in the Node.js runtime). Deliberately small:
 *  - assigns an anonymous visitor id cookie (m15_vid) on page requests, used for QR attribution
 *  - QR links are `${APP_ORIGIN}/?s=<store code>`: any page URL with `s` is redirected to the same URL WITHOUT `s`
 *    (other params kept), and the scan is written AFTER the response via `after()` — the redirect never waits for the DB.
 *    Bots, prefetches and non-GET requests are not recorded; the store must be ACTIVE (checked in recordScan).
 *  - redirects "/" to the default customer locale "/zh-CN" — or "/ko" when the m15_lang cookie says so (set by the
 *    添加到桌面 button on a Korean page, so the home-screen icon, start_url "/", reopens Korean)
 *  - English was removed: legacy "/en" and "/en/..." URLs redirect (308, or 307 together with a QR `s` param) to the same
 *    path under "/zh-CN" — query string kept
 *  - TRIAL_MODE=1 (src/server/trial.ts): adds X-Robots-Tag: noindex, nofollow to every page
 * Authorization is NOT done here — every API route handler checks session/role/ownership itself.
 * /api is excluded from the matcher: proxy buffers request bodies (10MB default), which would truncate uploads.
 * Static files are excluded too — incl. /manifest.webmanifest and /icons/*.png, which must never be redirected.
 */
export function proxy(request: NextRequest) {
  const url = request.nextUrl;
  const existing = request.cookies.get(COOKIES.visitor)?.value;
  const visitorId = isVisitorId(existing) ? existing : newVisitorId();

  let res: NextResponse;
  const hasStoreParam = url.searchParams.has("s");
  const legacy = legacyLocalePath(url.pathname);
  if (hasStoreParam || url.pathname === "/" || legacy) {
    const next = url.clone();
    next.searchParams.delete("s");
    if (legacy) next.pathname = legacy;
    if (next.pathname === "/") next.pathname = "/" + rootLocale(request.cookies.get(LANG_COOKIE)?.value);
    // permanent only for the plain language move; QR / root redirects stay temporary (never cached)
    res = NextResponse.redirect(next, legacy && !hasStoreParam ? 308 : 307);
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
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|.*\\.(?:png|jpg|jpeg|webp|svg|mp4|ico|txt|xml|webmanifest)$).*)"],
};
