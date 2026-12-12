import { Suspense } from "react";
import { notFound } from "next/navigation";
import { isLocale, translator, type Locale } from "@/i18n";
import { Footer, Header } from "@/components/customer/Header";
import { AreaChips, Feed, FeedFallback } from "@/components/customer/Feed";
import { AddToHome } from "@/components/customer/AddToHome";

/** 租房 tab (default): 1-month + area chips, 添加到桌面 button, 今日推荐 rail, feed of approved rental listings. */
export default async function RentPage({ params, searchParams }: PageProps<"/[locale]">) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const tr = translator(locale as Locale);
  return (
    <>
      <Header locale={locale} active="rent" />
      <main id="main">
        <Suspense fallback={<AreaChips locale={locale} area={null} />}>
          {searchParams.then((sp) => (
            <AreaChips locale={locale} area={typeof sp.area === "string" ? sp.area : null} oneMonth={sp.m1 === "1"} />
          ))}
        </Suspense>
        <div className="note">{tr("rent.note")}</div>
        <AddToHome locale={locale} />
        <Suspense fallback={<FeedFallback locale={locale} />}>
          <Feed locale={locale} sec="rent" searchParams={searchParams} />
        </Suspense>
      </main>
      <Footer locale={locale} />
    </>
  );
}
