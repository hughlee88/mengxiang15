/**
 * Tiny typed i18n for the customer UI (no external library).
 *  - Dictionaries: zh-CN (default, source of the key set), ko — flat "group.key" → string. English was removed
 *    (customers are Chinese-speaking); old /en/... URLs are redirected to /zh-CN/... by src/proxy.ts.
 *  - Placeholders: "{name}" replaced from vars
 *  - Plurals: a key may have a "<key>_one" variant (present in both dictionaries; zh-CN / ko repeat the plural
 *    text). It is used when the count var ({n}, else {months}) is exactly 1 — see pluralKey / fillCount.
 * Staff screens (/admin) are Korean only and do not use these dictionaries.
 * Safe to import from server and client components; client components should receive only the strings they need.
 */
import zhCN from "./zh-CN.json";
import ko from "./ko.json";
import { pluralKey } from "./plural";

export { fillCount, pluralKey } from "./plural";

export const LOCALES = ["zh-CN", "ko"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "zh-CN";

export type MsgKey = keyof typeof zhCN;
export type Dict = Record<MsgKey, string>;

const DICTS: Record<Locale, Dict> = { "zh-CN": zhCN, ko: ko as Dict };

export function isLocale(v: unknown): v is Locale {
  return typeof v === "string" && (LOCALES as readonly string[]).includes(v);
}

export function getDict(locale: Locale): Dict {
  return DICTS[locale] ?? DICTS[DEFAULT_LOCALE];
}

export type Vars = Record<string, string | number>;

export function format(template: string, vars?: Vars): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

/** t(locale, key, vars) — picks the "_one" variant when the count var is 1 */
export function t(locale: Locale, key: MsgKey, vars?: Vars): string {
  const d = getDict(locale);
  const k = pluralKey(d, key, vars);
  return format(d[k] ?? DICTS[DEFAULT_LOCALE][k] ?? key, vars);
}

/** Bound translator for a locale: const tr = translator("ko"); tr("tab.rent") */
export function translator(locale: Locale) {
  return (key: MsgKey, vars?: Vars) => t(locale, key, vars);
}
export type T = ReturnType<typeof translator>;

/** Pick a subset of strings to pass to a client component as props (keeps client bundles small). */
export function pick<K extends MsgKey>(locale: Locale, keys: readonly K[]): Record<K, string> {
  const d = getDict(locale);
  const out = {} as Record<K, string>;
  for (const k of keys) out[k] = d[k];
  return out;
}

/** <html lang> / Intl locale */
export const HTML_LANG: Record<Locale, string> = { "zh-CN": "zh-CN", ko: "ko" };
