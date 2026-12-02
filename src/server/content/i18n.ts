/**
 * Content translations (content_i18n) — pure helpers. Same rules as listings (HANDOFF 2.8):
 *  - ko row = Korean original (owner / ADMIN). zh-CN / en rows = machine draft or human text, shown to customers only
 *    when reviewStatus = published (interpreter / ADMIN).
 *  - Publishing a zh-CN / en row needs a title and a translation of every non-empty Korean `extra` value (and desc).
 *  - Customer text: requested language → zh-CN; the ko original is used for ko customers without review.
 *    A Korean value is never shown to zh-CN / en customers: a missing translation is null + listed in `untranslated`.
 */
import { CONTENT_EXTRA_FIELDS, extraKeysOf, type ContentType } from "@/lib/content-fields";
import { fallbackOrder, fromDbLang, type ApiLang, type DbLang } from "@/lib/lang";

export interface ContentTextRow {
  lang: DbLang;
  title: string;
  desc: string;
  tags: string[];
  extra: unknown;
  reviewStatus: string;
}

/** keep only the type's extra keys with non-empty string values (trimmed, max length per key) */
export function cleanExtra(type: ContentType, v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const f of CONTENT_EXTRA_FIELDS[type]) {
    const x = (v as Record<string, unknown>)[f.key];
    if (typeof x === "string" && x.trim()) out[f.key] = x.trim().slice(0, f.max);
  }
  return out;
}

export interface MissingTranslation {
  key: string;
  label: string;
}

/** What a zh-CN / en row still lacks to be published, given the Korean original. */
export function contentTranslationMissing(
  type: ContentType,
  ko: { title: string; desc: string; extra: unknown } | null,
  row: { title: string; desc: string; extra: unknown },
): MissingTranslation[] {
  const miss: MissingTranslation[] = [];
  if (!row.title.trim()) miss.push({ key: "title", label: "제목" });
  if (ko?.desc.trim() && !row.desc.trim()) miss.push({ key: "desc", label: "소개" });
  const src = cleanExtra(type, ko?.extra);
  const tr = cleanExtra(type, row.extra);
  for (const f of CONTENT_EXTRA_FIELDS[type]) if (src[f.key] && !tr[f.key]) miss.push({ key: `extra.${f.key}`, label: f.ko });
  return miss;
}

/** Which rows qualify as customer text for a language (ko original needs only a title; others must be published). */
export function rowIsPublic(r: Pick<ContentTextRow, "lang" | "title" | "reviewStatus">): boolean {
  return r.lang === "ko" ? !!r.title.trim() : r.reviewStatus === "published" && !!r.title.trim();
}

export interface PublicContentText {
  lang: ApiLang;
  title: string;
  desc: string;
  tags: string[];
  /** extra values in `lang`; keys whose translation is missing are null */
  extra: Record<string, string | null>;
  /** extra keys present in Korean but not translated in `lang` (value null) */
  untranslated: string[];
}

export function pickPublicContentText(type: ContentType, rows: readonly ContentTextRow[], requested: ApiLang): PublicContentText | null {
  const ko = rows.find((r) => r.lang === "ko") ?? null;
  const koExtra = cleanExtra(type, ko?.extra);
  for (const lang of fallbackOrder(requested)) {
    const r = rows.find((x) => fromDbLang(x.lang) === lang);
    if (!r || !rowIsPublic(r)) continue;
    const tr = cleanExtra(type, r.extra);
    const extra: Record<string, string | null> = {};
    const untranslated: string[] = [];
    for (const k of extraKeysOf(type)) {
      if (lang === "ko") {
        if (koExtra[k]) extra[k] = koExtra[k];
        continue;
      }
      if (tr[k]) extra[k] = tr[k];
      else if (koExtra[k]) {
        extra[k] = null;
        untranslated.push(k);
      }
    }
    return { lang, title: r.title, desc: r.desc, tags: r.tags, extra, untranslated };
  }
  return null;
}
