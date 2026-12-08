import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { PARTNER_AREAS, PARTNER_CATEGORIES } from "@/lib/content-fields";
import { isLocale, t, translator, type Locale, type MsgKey } from "@/i18n";
import { Footer, Header } from "@/components/customer/Header";
import { EmptyState, FeedFallback } from "@/components/customer/Feed";
import { ExternalLinkSmall } from "@/components/customer/ExternalLink";
import { CoverMedia, LinkChips, isId, listCards, one, type PartnerCard } from "@/components/customer/content";

export async function generateMetadata({ params }: PageProps<"/[locale]/ad">): Promise<Metadata> {
  const { locale } = await params;
  return isLocale(locale) ? { title: t(locale, "tab.ad") } : {};
}

const AREAS = Object.keys(PARTNER_AREAS);
const CATS = Object.keys(PARTNER_CATEGORIES);

/** 商家 tab: area + category chips, partner posts with the benefit line (demo render ad). */
export default async function AdPage({ params, searchParams }: PageProps<"/[locale]/ad">) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return (
    <>
      <Header locale={locale} active="ad" />
      <main id="main">
        <Suspense fallback={<FeedFallback locale={locale} />}>
          <AdBody locale={locale} searchParams={searchParams} />
        </Suspense>
      </main>
      <Footer locale={locale} />
    </>
  );
}

async function AdBody({ locale, searchParams }: { locale: Locale; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  await connection();
  const tr = translator(locale);
  const area = AREAS.includes(one(sp.area) ?? "") ? one(sp.area)! : null;
  const category = CATS.includes(one(sp.category) ?? "") ? one(sp.category)! : null;
  const cursor = isId(one(sp.cursor)) ? one(sp.cursor) : undefined;
  const { items, nextCursor } = await listCards<PartnerCard>("PARTNER", locale, { area: area ?? undefined, category: category ?? undefined, cursor });
  const base = `/${locale}/ad`;
  const href = (a: string | null, c: string | null, cur?: string) => {
    const q = new URLSearchParams();
    if (a) q.set("area", a);
    if (c) q.set("category", c);
    if (cur) q.set("cursor", cur);
    const s = q.toString();
    return s ? `${base}?${s}` : base;
  };
  return (
    <>
      <LinkChips label={tr("ad.areaFilter")} current={area} allLabel={tr("area.all")} href={(k) => href(k, category)} items={AREAS.map((a) => ({ key: a, label: tr(`area.${a === "nohyeong" || a === "yeon" ? a : "other"}`) }))} />
      <LinkChips label={tr("ad.catFilter")} current={category} allLabel={tr("ad.allCats")} href={(k) => href(area, k)} items={CATS.map((c) => ({ key: c, label: tr(`ad.cat.${c}` as MsgKey) }))} />
      <div className="note">{tr("ad.note")}</div>
      {items.length ? (
        items.map((x, i) => {
          const detail = `/${locale}/ad/${x.id}`;
          const benefit = x.extra.benefitShort || tr("ad.benefitDefault");
          return (
            <article className="post" key={x.id} aria-label={x.text.title}>
              <header className="ph">
                <span className="av av-ad" aria-hidden="true">{tr("ad.avatar")}</span>
                <div>
                  <b lang={x.text.lang}>{x.text.title}</b>
                  <small>
                    {tr(`ad.cat.${x.category}` as MsgKey)}
                    {x.area ? ` · ${tr(`area.${x.area === "nohyeong" || x.area === "yeon" ? x.area : "other"}`)}` : ""}
                  </small>
                </div>
              </header>
              <CoverMedia card={x} href={detail} label={tr("feed.openDetail", { title: x.text.title })} priority={i === 0} chip={tr("ad.chip")} />
              <div className="cap">
                <div className="price ben" lang={x.extra.benefitShort ? x.text.lang : undefined}>{benefit}</div>
                <Link className="more" href={detail} prefetch={false}>{tr("ad.more")}</Link>
                <ExternalLinkSmall url={x.linkUrl} locale={locale} />
              </div>
            </article>
          );
        })
      ) : (
        <EmptyState text={tr("ad.empty")} actions={[...(area || category ? [{ href: href(null, null), label: tr("empty.showAll"), primary: true }] : []), { href: `/${locale}/ask`, label: tr("empty.ask") }]} />
      )}
      {nextCursor && (
        <div style={{ padding: "16px 14px" }}>
          <Link className="go alt" href={href(area, category, nextCursor)}>{tr("feed.loadMore")}</Link>
        </div>
      )}
    </>
  );
}
