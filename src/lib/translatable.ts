/**
 * Free-text listing/office values that brokers type in Korean and that therefore need a per-language
 * translation before Chinese/English customers may see them. Shared by server and UI (no server imports).
 *
 * Number / enum / date / boolean fields (areaM2, objType, dealType, money, floorsTotal, approvalDate,
 * direction, rooms, baths, terms.*, est numeric) are rendered by the UI from dictionaries and are NOT here.
 *
 * Keys used in listing_i18n.fields:
 *   legal: "addr" | "mgmtItems" | "floor" | "moveIn" | "parking"
 *   est:   "est.<key>" for est fields of type "t" (nearby, official, appraisal, zoning, bNearby, ..., lot)
 */
import { EST_FIELDS, LEGAL_FIELDS, estFieldsFor, type LegalKey, type ListingSec, type PropertyType } from "./listing-fields";

/** Hangul syllables, jamo and compatibility jamo. */
const HANGUL = /[ᄀ-ᇿ㄰-㆏ꥠ-꥿가-힯ힰ-퟿]/;

export function hasHangul(s: string | null | undefined): boolean {
  return !!s && HANGUL.test(s);
}

/** legal free-text keys (type "t") */
export const LEGAL_TEXT_KEYS: readonly LegalKey[] = LEGAL_FIELDS.filter((f) => f.type === "t").map((f) => f.key);

/** every est free-text key, prefixed "est." */
export const EST_TEXT_KEYS: readonly string[] = [
  ...new Set(Object.values(EST_FIELDS).flatMap((defs) => defs.filter((d) => d.type === "t").map((d) => `est.${d.key}`))),
];

/** All keys accepted in listing_i18n.fields */
export const TRANSLATABLE_KEYS: readonly string[] = [...LEGAL_TEXT_KEYS, ...EST_TEXT_KEYS];

/** Office fields with free text (tel / regNo are numbers/codes and are shown as-is). */
export const OFFICE_TEXT_KEYS = ["name", "addr", "brokerName"] as const;
export type OfficeTextKey = (typeof OFFICE_TEXT_KEYS)[number];

/**
 * Fields whose Korean original is the official/legal text: customers see `translation (original)`.
 * Everything else shows the translation only (or a neutral placeholder when it is missing).
 */
export const SHOW_ORIGINAL_KEYS: readonly string[] = ["legal.addr", "office.name", "office.addr", "office.brokerName"];

export interface TranslatableField {
  /** key in listing_i18n.fields ("addr", "est.nearby") */
  key: string;
  group: "legal" | "est";
  /** Korean label (admin UI) */
  label: string;
  /** current Korean (raw) value */
  source: string;
  /** false when the raw value contains no Hangul (e.g. "B1", "2") — shown as-is, no translation required */
  needsTranslation: boolean;
}

interface ListingTextSource {
  sec: ListingSec;
  ptype?: PropertyType | null;
  legal: Partial<Record<LegalKey, unknown>>;
  est?: Record<string, unknown> | null;
}

/** Non-empty free-text values applicable to this listing (land skips ★ building-only legal items). */
export function translatableFields(l: ListingTextSource): TranslatableField[] {
  const out: TranslatableField[] = [];
  const building = l.ptype !== "land";
  for (const f of LEGAL_FIELDS) {
    if (f.type !== "t" || (!building && f.buildingOnly)) continue;
    const v = l.legal[f.key];
    if (typeof v !== "string" || !v.trim()) continue;
    out.push({ key: f.key, group: "legal", label: f.ko, source: v, needsTranslation: hasHangul(v) });
  }
  if (l.sec === "estate") {
    const est = l.est ?? {};
    for (const d of estFieldsFor(l)) {
      if (d.type !== "t") continue;
      const v = est[d.key];
      if (typeof v !== "string" || !v.trim()) continue;
      out.push({ key: `est.${d.key}`, group: "est", label: d.ko, source: v, needsTranslation: hasHangul(v) });
    }
  }
  return out;
}

/** Snapshot of all free-text source values (for stale detection: compare before/after an edit). */
export function textSourceSnapshot(l: ListingTextSource): Record<string, string> {
  const o: Record<string, string> = {};
  for (const k of LEGAL_TEXT_KEYS) {
    const v = l.legal[k];
    if (typeof v === "string" && v.trim()) o[k] = v;
  }
  for (const [k, v] of Object.entries(l.est ?? {})) {
    if (typeof v === "string" && v.trim() && EST_TEXT_KEYS.includes(`est.${k}`)) o[`est.${k}`] = v;
  }
  return o;
}

export function snapshotsDiffer(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) if (a[k] !== b[k]) return true;
  return false;
}

/** Normalised translation map: known keys only, trimmed, empty values dropped. */
export function cleanFields(v: unknown): Record<string, string> {
  const o: Record<string, string> = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return o;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (!TRANSLATABLE_KEYS.includes(k) || typeof x !== "string") continue;
    const t = x.trim();
    if (t) o[k] = t;
  }
  return o;
}

export interface MissingTranslation {
  /** "addr" / "est.nearby" (listing field) or "office.name" (office field) */
  key: string;
  label: string;
  source: string;
  /** "stale": a translation exists but was made from another Korean value (`translatedFrom`) — re-translate or confirm */
  reason?: "missing" | "stale";
  translatedFrom?: string;
}

/** Listing fields that need a translation but have none in `fields`. */
export function missingFieldTranslations(l: ListingTextSource, fields: Record<string, string>): MissingTranslation[] {
  return translatableFields(l)
    .filter((f) => f.needsTranslation && !fields[f.key]?.trim())
    .map((f) => ({ key: f.key, label: f.label, source: f.source, reason: "missing" as const }));
}

/**
 * listing_i18n.field_sources: the Korean value each `fields` translation was made from. Known keys, string values only.
 */
export function cleanFieldSources(v: unknown): Record<string, string> {
  const o: Record<string, string> = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return o;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (TRANSLATABLE_KEYS.includes(k) && typeof x === "string") o[k] = x;
  return o;
}

/**
 * Translated fields whose Korean source changed since the translation was made (per-field staleness). Keys without a
 * recorded source (legacy rows) are not checked. Counted as missing for publishing (422 TRANSLATION_INCOMPLETE).
 */
export function staleFieldTranslations(l: ListingTextSource, fields: Record<string, string>, sources: Record<string, string>): MissingTranslation[] {
  return translatableFields(l)
    .filter((f) => f.needsTranslation && fields[f.key]?.trim() && sources[f.key] !== undefined && sources[f.key] !== f.source)
    .map((f) => ({ key: f.key, label: f.label, source: f.source, reason: "stale" as const, translatedFrom: sources[f.key] }));
}

/** Sources to record for `keys` = the listing's current Korean values (keys without a value are omitted). */
export function fieldSourcesFor(l: ListingTextSource, keys: Iterable<string>): Record<string, string> {
  const snap = textSourceSnapshot(l);
  const o: Record<string, string> = {};
  for (const k of keys) if (snap[k] !== undefined) o[k] = snap[k];
  return o;
}

const OFFICE_LABEL: Record<OfficeTextKey, string> = { name: "중개사무소 명칭", addr: "사무소 소재지", brokerName: "개업공인중개사 성명" };

export type OfficeText = Record<OfficeTextKey, string>;

/** Office fields that need a translation (raw has Hangul) but the published translation lacks it. `t` = null → none published. */
export function missingOfficeTranslations(raw: OfficeText, t: OfficeText | null, prefix = "office."): MissingTranslation[] {
  return OFFICE_TEXT_KEYS.filter((k) => hasHangul(raw[k]) && !t?.[k]?.trim()).map((k) => ({ key: `${prefix}${k}`, label: OFFICE_LABEL[k], source: raw[k] }));
}

/**
 * Localize one free-text value for a customer.
 *  - lang ko: the raw value
 *  - raw without Hangul (numbers/codes): the raw value
 *  - else the published translation, or null (missing → UI placeholder / original in parentheses)
 */
export function localizeValue(raw: string | null | undefined, translation: string | null | undefined, korean: boolean): { value: string | null; missing: boolean } {
  if (raw == null || !raw.trim()) return { value: raw ?? null, missing: false };
  if (korean || !hasHangul(raw)) return { value: raw, missing: false };
  const t = translation?.trim();
  return t ? { value: t, missing: false } : { value: null, missing: true };
}
