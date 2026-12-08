"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { Locale } from "@/i18n";
import type { FavoriteStrings } from "./MyPageKeys";

export type FavoriteType = "listing" | "shop" | "tour" | "travel" | "partner";

const HEART = "M12 20.5s-7.5-4.6-9.3-9.2C1.4 8 3.4 4.5 6.9 4.5c2 0 3.6 1.1 5.1 3 1.5-1.9 3.1-3 5.1-3 3.5 0 5.5 3.5 4.2 6.8-1.8 4.6-9.3 9.2-9.3 9.2z";

type FavList = { guest: true } | { guest: false; ids: Set<string> } | null;
/**
 * One GET /api/me/favorites?type= per page load, shared by every heart on the page (a feed shows many cards).
 * null = could not load (hearts show "off" and still work).
 */
const lists = new Map<FavoriteType, Promise<FavList>>();
function loadFavorites(type: FavoriteType): Promise<FavList> {
  let p = lists.get(type);
  if (!p) {
    p = fetch(`/api/me/favorites?type=${type}`, { credentials: "same-origin" })
      .then(async (r): Promise<FavList> => {
        if (r.status === 401 || r.status === 403) return { guest: true };
        if (!r.ok) return null;
        const j = (await r.json()) as { data: { items: { id: string }[] } };
        return { guest: false, ids: new Set(j.data.items.map((x) => x.id)) };
      })
      .catch(() => null);
    lists.set(type, p);
    // a failed load is retried by the next mount (e.g. the next page)
    p.then((v) => v === null && lists.delete(type));
  }
  return p;
}
function remember(type: FavoriteType, id: string, on: boolean) {
  void lists.get(type)?.then((v) => {
    if (v && !v.guest) {
      if (on) v.ids.add(id);
      else v.ids.delete(id);
    }
  });
}

/**
 * ♡ 收藏 toggle (HANDOFF 2.5 관심 물건) on detail pages and on feed media (variant "media": bottom-right overlay,
 * fills tangerine when saved). Logged-in customers: POST / DELETE /api/me/favorites.
 * Guests (401 / 403): a link to the login page that comes back to this page. One shared request per page load.
 */
export function FavoriteButton({ type, id, locale, s, variant = "inline" }: { type: FavoriteType; id: string; locale: Locale; s: FavoriteStrings; variant?: "inline" | "media" }) {
  const [state, setState] = useState<"loading" | "guest" | "on" | "off">("loading");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  const [pop, setPop] = useState(false);
  const [here, setHere] = useState(`/${locale}`);
  const cls = variant === "media" ? "ib cm-heart fh" : "ib cm-heart";

  useEffect(() => {
    let live = true;
    const h = setTimeout(() => live && setHere(window.location.pathname + window.location.search), 0);
    loadFavorites(type).then((v) => {
      if (!live) return;
      if (v?.guest) return setState("guest");
      setState(v && v.ids.has(id) ? "on" : "off");
    });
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
      <Link className={cls} href={`/${locale}/login?next=${encodeURIComponent(here)}`} prefetch={false} aria-label={s["fav.login"]} title={s["fav.login"]}>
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
      else if (r.ok) {
        setState(on ? "off" : "on");
        setPop(!on);
        remember(type, id, !on);
      } else setErr(true);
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
        className={`${cls}${on ? " on" : ""}${pop && on ? " pop" : ""}`}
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
