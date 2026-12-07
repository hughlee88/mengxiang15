"use client";

import { useEffect, useRef, type MouseEvent } from "react";
import { LOCALES, type Locale } from "@/i18n";
import { IconChevronDown } from "./icons";

/**
 * Compact language menu: one small button with the current language code (中 / 한 / EN) that opens a 3-item menu.
 * Built on <details>/<summary>, so it opens and the plain links work without JS (→ locale home). With JS the
 * current path and query string are kept, only the first path segment (locale) is swapped; the menu also closes
 * on an outside tap and on Escape. No router hooks, so it is safe in any prerendered shell.
 */
export function LangSwitcher({
  locale, label, switchLabel, names, short,
}: {
  locale: Locale;
  /** menu (nav) label, e.g. 语言 */
  label: string;
  /** button label, e.g. 切换语言（当前：中文） */
  switchLabel: string;
  names: Record<Locale, string>;
  short: Record<Locale, string>;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onDown = (e: PointerEvent) => {
      if (el.open && !el.contains(e.target as Node)) el.open = false;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && el.open) {
        el.open = false;
        el.querySelector("summary")?.focus();
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, []);
  function go(e: MouseEvent<HTMLAnchorElement>, to: Locale) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    if (ref.current) ref.current.open = false;
    if (to === locale) return;
    const { pathname, search, hash } = window.location;
    const parts = pathname.split("/");
    if ((LOCALES as readonly string[]).includes(parts[1] ?? "")) parts[1] = to;
    else parts.splice(1, 0, to);
    window.location.assign(parts.join("/") + search + hash);
  }
  return (
    <details className="langs" ref={ref}>
      <summary aria-label={switchLabel} title={switchLabel}>
        <span lang={locale} aria-hidden="true">{short[locale]}</span>
        <IconChevronDown />
      </summary>
      <nav className="langm" aria-label={label}>
        {LOCALES.map((l) => (
          <a key={l} href={`/${l}`} hrefLang={l} lang={l} aria-current={l === locale ? "true" : undefined} onClick={(e) => go(e, l)}>
            <span>{names[l]}</span>
            <b aria-hidden="true">{short[l]}</b>
          </a>
        ))}
      </nav>
    </details>
  );
}
