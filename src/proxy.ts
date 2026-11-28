import { NextResponse, type NextRequest } from "next/server";

/**
 * Proxy (Next 16 replacement for middleware). Deliberately minimal:
 *  - assigns an anonymous visitor id cookie (m15_vid) on page requests, used for QR attribution (W2)
 *  - redirects "/" to the default customer locale "/zh-CN", keeping the query string (QR links are /?s=<store>)
 * Authorization is NOT done here — every API route handler checks session/role/ownership itself.
 * /api is excluded from the matcher: proxy buffers request bodies (10MB default), which would truncate uploads.
 */
const VISITOR_COOKIE = "m15_vid";

export function proxy(request: NextRequest) {
  let res: NextResponse;
  if (request.nextUrl.pathname === "/") {
    const url = request.nextUrl.clone();
    url.pathname = "/zh-CN"; // search (?s=S0001 …) is preserved by clone()
    res = NextResponse.redirect(url, 307);
  } else {
    res = NextResponse.next();
  }
  if (!request.cookies.get(VISITOR_COOKIE)) {
    res.cookies.set(VISITOR_COOKIE, "v" + crypto.randomUUID().replace(/-/g, ""), {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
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
