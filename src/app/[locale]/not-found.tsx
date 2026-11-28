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
      <p>{tr("detail.notFound")}</p>
      <Link className="go alt" href={`/${locale}`} style={{ margin: "16px auto 0" }}>
        {tr("soon.backToRent")}
      </Link>
    </main>
  );
}
