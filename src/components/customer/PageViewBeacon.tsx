"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { IN_APP_KEY } from "./BackLink";

/**
 * Own page-view log (no third-party analytics): one small beacon per customer route change to POST /api/track/pv.
 * sendBeacon sends text/plain (accepted by the route); falls back to a keepalive fetch.
 */
export function PageViewBeacon({ lang }: { lang: string }) {
  const path = usePathname();
  const last = useRef<string | null>(null);
  useEffect(() => {
    // one beacon per path (also dedupes the dev StrictMode double effect)
    if (!path || last.current === path) return;
    const body = JSON.stringify({ path, lang, referrer: last.current === null ? document.referrer || null : null });
    // second page of this visit → the detail headers' back arrow may use history.back() (src/components/customer/BackLink.tsx)
    if (last.current !== null)
      try {
        sessionStorage.setItem(IN_APP_KEY, "1");
      } catch {
        /* storage blocked */
      }
    last.current = path;
    try {
      if (navigator.sendBeacon?.("/api/track/pv", body)) return;
    } catch {
      /* fall through */
    }
    fetch("/api/track/pv", { method: "POST", body, keepalive: true, credentials: "same-origin" }).catch(() => {});
  }, [path, lang]);
  return null;
}
