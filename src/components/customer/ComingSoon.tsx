import Link from "next/link";
import { translator, type Locale } from "@/i18n";
import { Footer, Header, type TabKey } from "./Header";

export function ComingSoon({ locale, tab }: { locale: Locale; tab: Exclude<TabKey, "rent" | "estate" | "ask"> }) {
  const tr = translator(locale);
  return (
    <>
      <Header locale={locale} active={tab} />
      <main id="main">
        <div className="empty">
          <h1 style={{ fontSize: 20, color: "var(--ink)", margin: "0 0 8px" }}>{tr("soon.title")}</h1>
          <p>{tr(`soon.${tab}`)}</p>
          <Link className="go alt" href={`/${locale}`} style={{ margin: "16px auto 0" }}>
            {tr("soon.backToRent")}
          </Link>
        </div>
      </main>
      <Footer locale={locale} />
    </>
  );
}
