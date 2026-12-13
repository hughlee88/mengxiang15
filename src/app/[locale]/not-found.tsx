import Link from "next/link";
import { locale as rootLocale } from "next/root-params";
import { DEFAULT_LOCALE, isLocale, translator } from "@/i18n";

/** Localized 404 inside the customer area (e.g. a listing that is not approved / no longer public). */
export default async function NotFound() {
  const l = await rootLocale().catch(() => undefined);
  const locale = isLocale(l) ? l : DEFAULT_LOCALE;
  const tr = translator(locale);
  return (
    <main id="main" className="empty">
      <p>{tr("notFound.text")}</p>
      <div style={{ display: "flex", gap: 8, justifyContent: "center", flexWrap: "wrap", marginTop: 16 }}>
        <Link className="go alt" href={`/${locale}`}>{tr("tab.rent")}</Link>
        <Link className="go alt" href={`/${locale}/estate`}>{tr("tab.estate")}</Link>
        <Link className="go alt" href={`/${locale}/shop`}>{tr("tab.shop")}</Link>
      </div>
    </main>
  );
}
