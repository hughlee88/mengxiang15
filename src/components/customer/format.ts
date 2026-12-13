import { formatWon } from "@/lib/money";
import { LEGAL_FIELDS, type DealType, type LegalKey, type RentArea, type PropertyType } from "@/lib/listing-fields";
import type { Locale, T } from "@/i18n";

/** 1,234,567 (digit grouping only, integer input) */
function group(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * Customer money text (integer KRW). Exact amounts only — nothing is rounded:
 *  - ko:    1,500,000 → "150만 원" · 350,000,000 → "3억 5,000만 원" · 300,000,000 → "3억 원" · 1,234,567 → "1,234,567원"
 *  - zh-CN: 1,500,000 → "150万韩元" · 350,000,000 → "3.5亿韩元" · 352,340,000 → "3亿5234万韩元" · 1,234,567 → "1,234,567韩元"
 * 만/万 units are used only for exact multiples of 10,000; anything else falls back to the full number.
 */
export function readableWon(v: number | bigint, locale: Locale): string {
  const n = typeof v === "bigint" ? Number(v) : v;
  if (!Number.isSafeInteger(n)) return formatWon(v);
  const sign = n < 0 ? "-" : "";
  const a = Math.abs(n);
  if (a === 0 || a % 10000 !== 0) return locale === "ko" ? `${sign}${group(a)}원` : `${sign}${group(a)}韩元`;
  const eok = Math.floor(a / 100000000);
  const man = (a % 100000000) / 10000; // integer 0..9999
  if (locale === "ko") {
    if (eok && man) return `${sign}${group(eok)}억 ${group(man)}만 원`;
    if (eok) return `${sign}${group(eok)}억 원`;
    return `${sign}${group(man)}만 원`;
  }
  // zh-CN
  if (eok) {
    if (!man) return `${sign}${eok}亿韩元`;
    // up to two decimals reads naturally (3.5亿 / 3.25亿); otherwise 亿 + 万 (3亿5234万)
    if (man % 100 === 0) return `${sign}${eok}.${String(man / 100).padStart(2, "0").replace(/0+$/, "")}亿韩元`;
    return `${sign}${eok}亿${man}万韩元`;
  }
  return `${sign}${man}万韩元`;
}

/** reference yuan text for a won amount at `krwPerCny` won per yuan: "9,474" (rounded to whole yuan); null when rate ≤ 0 or nothing */
export function cnyRefAmount(v: number | bigint, krwPerCny: number): string | null {
  const n = typeof v === "bigint" ? Number(v) : v;
  if (!Number.isFinite(n) || n <= 0 || !(krwPerCny > 0)) return null;
  const y = Math.round(n / krwPerCny);
  return y > 0 ? group(y) : null;
}

/** Bound money formatter for a customer locale. */
export const wonFor = (locale: Locale) => (v: number | bigint) => readableWon(v, locale);

/** demo priceLine(): [main, sub] — rent: "月租150万韩元" + "押金150万韩元" (shown "main · sub") */
export function priceLine(
  l: { sec: "rent" | "estate"; dealType: DealType | null; deposit: number | null; rent: number | null; sale: number | null },
  tr: T,
  locale: Locale,
): [string, string] {
  const won = wonFor(locale);
  if (l.dealType === "SALE") return [l.sale ? won(l.sale) : tr("price.saleNegotiable"), ""];
  if (l.sec === "rent" || l.dealType === "MONTHLY" || l.dealType === "LEASE") {
    return [
      l.rent ? tr("price.perMonth", { amount: won(l.rent) }) : tr("price.rentNegotiable"),
      l.deposit !== null && l.deposit !== undefined ? tr("price.deposit", { amount: won(l.deposit) }) : "",
    ];
  }
  return [l.deposit ? won(l.deposit) : tr("price.negotiable"), ""];
}

/** First keyword chip of a rental: minimum rental period ("1달 가능" / "N개월 이상 가능"); null when unknown. */
export function stayChip(l: { sec: "rent" | "estate"; minMonths: number | null }, tr: T): { label: string; one: boolean } | null {
  if (l.sec !== "rent" || !l.minMonths || l.minMonths < 1) return null;
  return l.minMonths === 1 ? { label: tr("stay.oneMonth"), one: true } : { label: tr("stay.minMonths", { n: l.minMonths }), one: false };
}

export function subLabel(l: { sec: "rent" | "estate"; area: RentArea | null; ptype: PropertyType | null }, tr: T): string {
  if (l.sec === "rent") return l.area ? tr(`area.${l.area}`) : "";
  return l.ptype ? tr(`ptype.${l.ptype}`) : "";
}

/** Label of a legal field for the customer language: ko → official Korean label (without the unit), zh-CN → dictionary. */
export function legalLabel(locale: Locale, key: LegalKey, tr: T): string {
  if (locale === "ko") {
    const def = LEGAL_FIELDS.find((f) => f.key === key);
    return (def?.ko ?? key).replace(/\((원|원\/월|㎡)\)$/, "");
  }
  return tr(`legal.${key}`);
}

export type FactKey = "rooms" | "baths" | "areaM2" | "floor" | "parking";
export const FACT_KEYS: readonly FactKey[] = ["rooms", "baths", "areaM2", "floor", "parking"];

/** "33.00" → "33", "25.50" → "25.5" */
export function m2Text(v: number): string {
  return String(Math.round(v * 100) / 100);
}

/**
 * Key facts row (rooms · baths · area ㎡ · floor · parking): only values that exist in the (already localized)
 * legal particulars, in that order. Text values (floor, parking) are shown as given.
 */
export function listingFacts(legal: Partial<Record<FactKey, string | number | null | undefined>>): { key: FactKey; value: string }[] {
  const out: { key: FactKey; value: string }[] = [];
  for (const k of FACT_KEYS) {
    const v = legal[k];
    if (v === null || v === undefined || v === "") continue;
    if (k === "areaM2") {
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) continue;
      out.push({ key: k, value: `${m2Text(n)}㎡` });
    } else if (k === "rooms" || k === "baths") {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1) continue;
      out.push({ key: k, value: String(n) });
    } else {
      const s = String(v).trim();
      if (s) out.push({ key: k, value: s });
    }
  }
  return out;
}
