import { LOCALES, translator, type Locale } from "@/i18n";
import { LangSwitcher } from "./LangSwitcher";

/** Server wrapper: passes only the strings the compact language menu needs. */
export function LangMenu({ locale }: { locale: Locale }) {
  const tr = translator(locale);
  const names = Object.fromEntries(LOCALES.map((l) => [l, tr(`lang.${l}`)])) as Record<Locale, string>;
  const short = Object.fromEntries(LOCALES.map((l) => [l, tr(`lang.short.${l}`)])) as Record<Locale, string>;
  return <LangSwitcher locale={locale} label={tr("lang.label")} switchLabel={tr("lang.switch", { name: names[locale] })} names={names} short={short} />;
}
