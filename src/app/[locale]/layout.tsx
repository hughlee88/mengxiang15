import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { HTML_LANG, LOCALES, isLocale, t } from "@/i18n";
import { PageViewBeacon } from "@/components/customer/PageViewBeacon";
import { TrialBanner } from "@/components/shared/TrialBanner";
import "../globals.css";

export function generateStaticParams() {
  return LOCALES.map((locale) => ({ locale }));
}

export async function generateMetadata({ params }: LayoutProps<"/[locale]">): Promise<Metadata> {
  const { locale } = await params;
  if (!isLocale(locale)) return {};
  return {
    title: { default: t(locale, "app.name"), template: `%s · ${t(locale, "app.name")}` },
    description: t(locale, "app.metaDesc"),
    robots: { index: false },
    alternates: { languages: Object.fromEntries(LOCALES.map((l) => [l, `/${l}`])) },
  };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#0f1116" },
  ],
};

/** Customer root layout (zh-CN | ko | en). Admin has its own root layout under /admin (Korean). */
export default async function CustomerRootLayout({ children, params }: LayoutProps<"/[locale]">) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return (
    <html lang={HTML_LANG[locale]}>
      <body>
        <a className="skip" href="#main">{t(locale, "app.skipToContent")}</a>
        <div className="app">{children}</div>
        <Suspense fallback={null}>
          <PageViewBeacon lang={locale} />
        </Suspense>
        <Suspense fallback={null}>
          <TrialBanner text={t(locale, "trial.banner")} />
        </Suspense>
      </body>
    </html>
  );
}
