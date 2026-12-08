/**
 * Customer-facing name of a business with an optional Chinese name (stores, travel agencies):
 * zh-CN → nameZh (fallback Korean name); ko → name. Blank values count as missing. (Legacy nameEn columns are not used.)
 */
export function localizedName(s: { name: string; nameZh?: string | null }, lang: string = "zh-CN"): string {
  if (lang === "ko") return s.name;
  return s.nameZh?.trim() || s.name;
}
