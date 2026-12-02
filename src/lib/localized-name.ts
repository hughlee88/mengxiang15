/**
 * Customer-facing name of a business with optional Chinese / English names (stores, travel agencies):
 * zh-CN → nameZh (fallback Korean name); en → nameEn → nameZh → name; ko → name. Blank values count as missing.
 */
export function localizedName(s: { name: string; nameZh?: string | null; nameEn?: string | null }, lang: string = "zh-CN"): string {
  const zh = s.nameZh?.trim();
  const en = s.nameEn?.trim();
  if (lang === "ko") return s.name;
  if (lang === "en") return en || zh || s.name;
  return zh || s.name;
}
