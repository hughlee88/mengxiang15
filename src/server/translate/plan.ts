/**
 * Pure helpers for machine-translation jobs: what to translate, and where the result may be written.
 * Rule (HANDOFF 2.8): machine output is a DRAFT. It may only replace a row that is itself an unreviewed machine
 * draft; anything a human wrote, reviewed or published is kept and the machine output goes to `machineSuggestion`.
 */
import { hasHangul, OFFICE_TEXT_KEYS, translatableFields, type OfficeText } from "@/lib/translatable";
import type { ListingSec, PropertyType } from "@/lib/listing-fields";

export interface ListingMtSource {
  title: string;
  desc: string;
  tags: string[];
  /** listing_i18n.fields keys ("addr", "est.nearby") → Korean value (only values that contain Hangul) */
  fields: Record<string, string>;
}

export function listingMtSource(
  ko: { title: string; desc: string; tags: string[] } | null,
  l: { sec: ListingSec; ptype: PropertyType | null; legal: Record<string, unknown>; est: Record<string, unknown> | null },
): ListingMtSource {
  const fields: Record<string, string> = {};
  for (const f of translatableFields({ sec: l.sec, ptype: l.ptype, legal: l.legal, est: l.est })) if (f.needsTranslation) fields[f.key] = f.source;
  return { title: ko?.title ?? "", desc: ko?.desc ?? "", tags: (ko?.tags ?? []).filter((t) => t.trim()), fields };
}

export function isEmptyListingSource(s: ListingMtSource): boolean {
  return !s.title.trim() && !s.desc.trim() && s.tags.length === 0 && Object.keys(s.fields).length === 0;
}

/** Flattens a source into one batch of strings and returns a function that rebuilds the translated object. */
export function flattenListingSource(s: ListingMtSource) {
  const keys = Object.keys(s.fields).sort();
  const texts = [s.title, s.desc, ...s.tags, ...keys.map((k) => s.fields[k]!)];
  const rebuild = (out: readonly string[]): ListingMtSource => {
    if (out.length !== texts.length) throw new Error(`translator returned ${out.length} strings for ${texts.length}`);
    let i = 0;
    const title = out[i++]!;
    const desc = out[i++]!;
    const tags = s.tags.map(() => out[i++]!);
    const fields: Record<string, string> = {};
    for (const k of keys) fields[k] = out[i++]!;
    return { title, desc, tags, fields };
  };
  return { texts, rebuild };
}

/** Office: only Hangul values are translated; codes / Latin text are copied as-is. */
export function flattenOfficeSource(o: OfficeText) {
  const keys = OFFICE_TEXT_KEYS.filter((k) => hasHangul(o[k]));
  const texts = keys.map((k) => o[k]);
  const rebuild = (out: readonly string[]): OfficeText => {
    if (out.length !== texts.length) throw new Error(`translator returned ${out.length} strings for ${texts.length}`);
    const r: OfficeText = { name: o.name, addr: o.addr, brokerName: o.brokerName };
    keys.forEach((k, i) => (r[k] = out[i]!));
    return r;
  };
  return { texts, rebuild, empty: OFFICE_TEXT_KEYS.every((k) => !o[k].trim()) };
}

export type MachineWrite = "create" | "overwrite" | "suggest";

/**
 * Where a machine result for an existing translation row goes:
 *  - no row → create it (source=machine, draft)
 *  - unreviewed machine draft → overwrite (still source=machine, draft)
 *  - anything else (human text in any state, or a machine text an interpreter reviewed / published) → keep the row,
 *    store the result in machineSuggestion (never public)
 */
export function decideMachineWrite(existing: { source: string; reviewStatus: string } | null): MachineWrite {
  if (!existing) return "create";
  if (existing.source === "machine" && existing.reviewStatus === "draft") return "overwrite";
  return "suggest";
}
