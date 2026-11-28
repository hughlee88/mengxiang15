/** Customer UI languages. Default 简体中文. Admin UI is Korean only. */
export const LANGS = ["zh-CN", "ko", "en"] as const;
export type ApiLang = (typeof LANGS)[number];
export const DEFAULT_LANG: ApiLang = "zh-CN";

/** Prisma enum value (zh-CN cannot be an identifier, so the client uses zh_CN; DB stores "zh-CN"). */
export type DbLang = "zh_CN" | "ko" | "en";

export function isApiLang(v: unknown): v is ApiLang {
  return typeof v === "string" && (LANGS as readonly string[]).includes(v);
}

export function toDbLang(l: ApiLang): DbLang {
  return l === "zh-CN" ? "zh_CN" : l;
}

export function fromDbLang(l: DbLang): ApiLang {
  return l === "zh_CN" ? "zh-CN" : l;
}

/**
 * Public read fallback order: requested → zh-CN.
 * Which row of each language qualifies is decided by pickPublicText() (server/listings/serialize.ts):
 * zh-CN/en need reviewStatus=published; ko (the broker's original) only needs a non-empty title.
 */
export function fallbackOrder(requested: ApiLang): ApiLang[] {
  return requested === "zh-CN" ? ["zh-CN"] : [requested, "zh-CN"];
}
