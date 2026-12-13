"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

/** set by PageViewBeacon once the customer has moved between two pages of this site (this tab) */
export const IN_APP_KEY = "m15.inapp";

/**
 * Back arrow of the detail headers: returns to the page the customer actually came from (keeps its filters / scroll —
 * e.g. 房产 list or an area filter) when that page was on this site; otherwise (opened from a shared link / QR) goes
 * to `fallback`.
 */
export function BackLink({ fallback, label, children }: { fallback: string; label: string; children: ReactNode }) {
  const router = useRouter();
  return (
    <Link
      className="ib"
      href={fallback}
      aria-label={label}
      onClick={(e) => {
        let inApp = false;
        try {
          inApp = sessionStorage.getItem(IN_APP_KEY) === "1";
        } catch {
          /* storage blocked → plain link */
        }
        if (inApp && window.history.length > 1) {
          e.preventDefault();
          router.back();
        }
      }}
    >
      {children}
    </Link>
  );
}
