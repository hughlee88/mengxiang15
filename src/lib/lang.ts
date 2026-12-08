/**
 * Customer UI / API languages. Default 简体中文. Admin UI is Korean only.
 * English was removed from the platform (customers are Chinese-speaking). The DB enum still has `en` and old rows are
 * kept, but they are never shown or edited; an API `lang=en` falls back to the default (zh-CN).
 */
export const LANGS = ["zh-CN", "ko"] as const;
export type ApiLang = (typeof LANGS)[number];
export const DEFAULT_LANG: ApiLang = "zh-CN";

/** Prisma enum value (zh-CN cannot be an identifier, so the client uses zh_CN; DB stores "zh-CN"). `en` = legacy rows only. */
export type DbLang = "zh_CN" | "ko" | "en";
/** Language of a stored row: an ApiLang, or the legacy "en" (never served — filter with isApiLang). */
export type StoredLang = ApiLang | "en";

export function isApiLang(v: unknown): v is ApiLang {
  return typeof v === "string" && (LANGS as readonly string[]).includes(v);
}

export function toDbLang(l: ApiLang): "zh_CN" | "ko" {
  return l === "zh-CN" ? "zh_CN" : l;
}

export function fromDbLang(l: DbLang): StoredLang {
  return l === "zh_CN" ? "zh-CN" : l;
}

/**
 * Public read fallback order: requested → zh-CN.
 * Which row of each language qualifies is decided by pickPublicText() (server/listings/serialize.ts):
 * zh-CN needs reviewStatus=published; ko (the broker's original) only needs a non-empty title. Legacy en rows are never read.
 */
export function fallbackOrder(requested: ApiLang): ApiLang[] {
  return requested === "zh-CN" ? ["zh-CN"] : [requested, "zh-CN"];
}
