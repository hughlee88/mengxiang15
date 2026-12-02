import { Suspense } from "react";
import { notFound } from "next/navigation";
import { isLocale, translator } from "@/i18n";
import { Footer, Header } from "@/components/customer/Header";
import { EstateChips, Feed, FeedFallback } from "@/components/customer/Feed";

/** 房产 tab: type (公寓/独栋住宅/商住公寓/商铺/土地) + area chips, approved estate listings (sale price), or an empty state. */
export default async function EstatePage({ params, searchParams }: PageProps<"/[locale]/estate">) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const tr = translator(locale);
  return (
    <>
      <Header locale={locale} active="estate" />
      <main id="main">
        <Suspense fallback={<EstateChips locale={locale} ptype={null} area={null} />}>
          {searchParams.then((sp) => (
            <EstateChips locale={locale} ptype={typeof sp.ptype === "string" ? sp.ptype : null} area={typeof sp.area === "string" ? sp.area : null} />
          ))}
        </Suspense>
        <div className="note">{tr("estate.note")}</div>
        <Suspense fallback={<FeedFallback locale={locale} />}>
          <Feed locale={locale} sec="estate" searchParams={searchParams} />
        </Suspense>
      </main>
      <Footer locale={locale} />
    </>
  );
}
