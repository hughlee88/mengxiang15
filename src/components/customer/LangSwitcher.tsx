"use client";

import type { MouseEvent } from "react";
import { LOCALES, type Locale } from "@/i18n";

/**
 * 中文 / 한국어 / English. Plain links (work without JS → locale home); with JS the current path and query
 * string are kept, only the first path segment (locale) is swapped. No router hooks, so it is safe in any
 * prerendered shell.
 */
export function LangSwitcher({ locale, label, names }: { locale: Locale; label: string; names: Record<Locale, string> }) {
  function go(e: MouseEvent<HTMLAnchorElement>, to: Locale) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    if (to === locale) return;
    const { pathname, search, hash } = window.location;
    const parts = pathname.split("/");
    if ((LOCALES as readonly string[]).includes(parts[1] ?? "")) parts[1] = to;
    else parts.splice(1, 0, to);
    window.location.assign(parts.join("/") + search + hash);
  }
  return (
    <nav className="langs" aria-label={label}>
      {LOCALES.map((l) => (
        <a key={l} href={`/${l}`} hrefLang={l} lang={l} aria-current={l === locale ? "true" : undefined} onClick={(e) => go(e, l)}>
          {names[l]}
        </a>
      ))}
    </nav>
  );
}
