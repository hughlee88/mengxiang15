"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { Locale } from "@/i18n";
import type { FavoriteStrings } from "./MyPageKeys";

export type FavoriteType = "listing" | "shop" | "tour" | "travel" | "partner";

const HEART = "M12 20.5s-7.5-4.6-9.3-9.2C1.4 8 3.4 4.5 6.9 4.5c2 0 3.6 1.1 5.1 3 1.5-1.9 3.1-3 5.1-3 3.5 0 5.5 3.5 4.2 6.8-1.8 4.6-9.3 9.2-9.3 9.2z";

/**
 * ♡ 收藏 toggle on a detail page (HANDOFF 2.5 관심 물건). Logged-in customers: POST / DELETE /api/me/favorites.
 * Guests (401 / 403): a link to the login page that comes back to this page. One small request after load.
 */
export function FavoriteButton({ type, id, locale, s }: { type: FavoriteType; id: string; locale: Locale; s: FavoriteStrings }) {
  const [state, setState] = useState<"loading" | "guest" | "on" | "off">("loading");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  const [here, setHere] = useState(`/${locale}`);

  useEffect(() => {
    let live = true;
    const h = setTimeout(() => live && setHere(window.location.pathname), 0);
    fetch(`/api/me/favorites?type=${type}`, { credentials: "same-origin" })
      .then(async (r) => {
        if (!live) return;
        if (r.status === 401 || r.status === 403) return setState("guest");
        if (!r.ok) return setState("off");
        const j = (await r.json()) as { data: { items: { id: string }[] } };
        setState(j.data.items.some((x) => x.id === id) ? "on" : "off");
      })
      .catch(() => live && setState("off"));
    return () => {
      live = false;
      clearTimeout(h);
    };
  }, [type, id]);

  const icon = (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d={HEART} />
    </svg>
  );
  if (state === "guest") {
    return (
      <Link className="ib cm-heart" href={`/${locale}/login?next=${encodeURIComponent(here)}`} prefetch={false} aria-label={s["fav.login"]} title={s["fav.login"]}>
        {icon}
      </Link>
    );
  }
  const on = state === "on";
  async function toggle() {
    if (busy || state === "loading") return;
    setBusy(true);
    setErr(false);
    try {
      const r = await fetch("/api/me/favorites", {
        method: on ? "DELETE" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ type, id }),
        credentials: "same-origin",
      });
      if (r.status === 401 || r.status === 403) setState("guest");
      else if (r.ok) setState(on ? "off" : "on");
      else setErr(true);
    } catch {
      setErr(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        className={`ib cm-heart${on ? " on" : ""}`}
        aria-pressed={on}
        aria-label={on ? s["fav.saved"] : s["fav.add"]}
        title={on ? s["fav.saved"] : s["fav.add"]}
        disabled={busy || state === "loading"}
        onClick={toggle}
      >
        {icon}
      </button>
      {err && <span className="sr-only" role="alert">{s["fav.err"]}</span>}
    </>
  );
}
