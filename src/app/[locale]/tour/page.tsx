import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { TOUR_AREAS } from "@/lib/content-fields";
import { isLocale, t, translator, type Locale, type MsgKey } from "@/i18n";
import { Footer, Header } from "@/components/customer/Header";
import { EmptyState, FeedFallback } from "@/components/customer/Feed";
import { CoverMedia, LinkChips, Tags, isId, listCards, one, type TourCard } from "@/components/customer/content";

export async function generateMetadata({ params }: PageProps<"/[locale]/tour">): Promise<Metadata> {
  const { locale } = await params;
  return isLocale(locale) ? { title: t(locale, "tab.tour") } : {};
}

const AREAS = Object.keys(TOUR_AREAS);

/** 景点 tab: area chips + feed of tours (demo render tour). */
export default async function TourPage({ params, searchParams }: PageProps<"/[locale]/tour">) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return (
    <>
      <Header locale={locale} active="tour" />
      <main id="main">
        <Suspense fallback={<FeedFallback locale={locale} />}>
          <TourBody locale={locale} searchParams={searchParams} />
        </Suspense>
      </main>
      <Footer locale={locale} />
    </>
  );
}

async function TourBody({ locale, searchParams }: { locale: Locale; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  await connection();
  const tr = translator(locale);
  const area = AREAS.includes(one(sp.area) ?? "") ? one(sp.area)! : null;
  const cursor = isId(one(sp.cursor)) ? one(sp.cursor) : undefined;
  const { items, nextCursor } = await listCards<TourCard>("TOUR", locale, { area: area ?? undefined, cursor });
  const base = `/${locale}/tour`;
  return (
    <>
      <LinkChips
        label={tr("tour.areaFilter")} current={area} allLabel={tr("area.all")} href={(k) => (k ? `${base}?area=${k}` : base)}
        items={AREAS.map((a) => ({ key: a, label: tr(`tour.area.${a}` as MsgKey) }))}
      />
      <div className="note">{tr("tour.note")}</div>
      {items.length ? (
        items.map((x, i) => {
          const href = `/${locale}/tour/${x.id}`;
          const label = tr("feed.openDetail", { title: x.text.title });
          return (
            <article className="post" key={x.id} aria-label={x.text.title}>
              <header className="ph">
                <span className="av av-tour" aria-hidden="true">{tr("tour.avatar")}</span>
                <div>
                  <b lang={x.text.lang}>{x.text.title}</b>
                  <small>{x.area ? tr(`tour.area.${x.area}` as MsgKey) : tr("tour.default")}{x.agency ? ` · ${x.agency.name}` : ""}</small>
                </div>
              </header>
              <CoverMedia card={x} href={href} label={label} priority={i === 0} />
              <div className="cap">
                {x.text.desc && <p className="ttl" lang={x.text.lang}>{x.text.desc.length > 70 ? x.text.desc.slice(0, 70) + "…" : x.text.desc}</p>}
                <Tags tags={x.text.tags} lang={x.text.lang} />
                <Link className="more" href={href} prefetch={false}>{tr("tour.more")}</Link>
              </div>
            </article>
          );
        })
      ) : (
        <EmptyState text={tr("tour.empty")} actions={[...(area ? [{ href: base, label: tr("empty.showAll"), primary: true }] : []), { href: `/${locale}/ask`, label: tr("empty.ask") }]} />
      )}
      {nextCursor && (
        <div style={{ padding: "16px 14px" }}>
          <Link className="go alt" href={`${base}?${area ? `area=${area}&` : ""}cursor=${nextCursor}`}>{tr("feed.loadMore")}</Link>
        </div>
      )}
    </>
  );
}
