import { Suspense } from "react";
import { notFound } from "next/navigation";
import { isLocale, translator } from "@/i18n";
import { Footer, Header } from "@/components/customer/Header";
import { Feed, FeedFallback } from "@/components/customer/Feed";

/** 房产 tab: approved estate listings, or an empty state. */
export default async function EstatePage({ params, searchParams }: PageProps<"/[locale]/estate">) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const tr = translator(locale);
  return (
    <>
      <Header locale={locale} active="estate" />
      <main id="main">
        <div className="note" style={{ marginTop: 12 }}>{tr("estate.note")}</div>
        <Suspense fallback={<FeedFallback locale={locale} />}>
          <Feed locale={locale} sec="estate" searchParams={searchParams} />
        </Suspense>
      </main>
      <Footer locale={locale} />
    </>
  );
}
