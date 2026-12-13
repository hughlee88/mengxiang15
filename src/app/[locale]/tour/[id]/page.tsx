import { readableWon } from "@/components/customer/format";
import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { isLocale, t, translator, type Locale, type MsgKey } from "@/i18n";
import { ApiError } from "@/server/errors";
import { getPublicContent } from "@/server/content/public";
import { Carousel } from "@/components/customer/Carousel";
import { CopyButton } from "@/components/customer/CopyButton";
import { DetailSkeleton } from "@/components/customer/ListingDetail";
import { ExternalLinkButton } from "@/components/customer/ExternalLink";
import { MapButtons } from "@/components/customer/MapButtons";
import { ContentHeader, Kv, Tags, extraText, slidesOf, type TourItem } from "@/components/customer/content";

export async function generateMetadata({ params }: PageProps<"/[locale]/tour/[id]">): Promise<Metadata> {
  const { locale } = await params;
  return isLocale(locale) ? { title: t(locale, "tour.detailTitle") } : {};
}

/** 景点 detail: photos, description, address / hours, map (image + open-in-map-app links), agency contact, travel products. */
export default function TourDetailPage({ params }: PageProps<"/[locale]/tour/[id]">) {
  return (
    <Suspense fallback={<DetailSkeleton />}>
      <Detail params={params} />
    </Suspense>
  );
}

async function load(id: string, locale: Locale): Promise<TourItem> {
  try {
    return (await getPublicContent("TOUR", id, locale)) as unknown as TourItem;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) notFound();
    throw e;
  }
}

async function Detail({ params }: { params: PageProps<"/[locale]/tour/[id]">["params"] }) {
  const { locale, id } = await params;
  if (!isLocale(locale)) notFound();
  await connection();
  const x = await load(id, locale);
  const tr = translator(locale);
  const map = x.media.find((m) => m.category === "mapWide");
  const wechat = x.contact?.wechatId ?? null;
  return (
    <>
      <ContentHeader locale={locale} back={`/${locale}/tour`} titleKey="tour.detailTitle" fav={{ type: "tour", id: x.id }} />
      <main id="main">
        <Carousel items={slidesOf(x.media, x.text.title)} slideLabel={tr("detail.slide", { n: "{n}", total: "{total}" })} />
        <section className="sec">
          <div className="fine">{x.area ? tr(`tour.area.${x.area}` as MsgKey) : tr("tour.default")}</div>
          <h1 lang={x.text.lang} style={{ fontSize: 19, lineHeight: 1.3, margin: "4px 0 8px" }}>{x.text.title}</h1>
          <Tags tags={x.text.tags} lang={x.text.lang} />
          {x.text.desc && <p lang={x.text.lang} className="pre">{x.text.desc}</p>}
          <ExternalLinkButton url={x.linkUrl} locale={locale} />
        </section>

        {(x.extra.address !== undefined || x.extra.openHours !== undefined || map || x.mapUrl || x.location || x.addressKo) && (
          <section className="sec">
            <h2>{tr("tour.info")}</h2>
            <Kv rows={[[tr("tour.address"), extraText(x, "address", tr)], [tr("tour.openHours"), extraText(x, "openHours", tr)]]} />
            {map && (
              // eslint-disable-next-line @next/next/no-img-element -- own /api/media
              <img src={map.url} alt={tr("media.mapWide")} loading="lazy" decoding="async" style={{ width: "100%", borderRadius: 10, marginTop: 10 }} />
            )}
            <MapButtons point={x.location} name={x.text.title} locale={locale} otherUrl={x.mapUrl} addressKo={x.addressKo} addressZh={x.addressZh} />
          </section>
        )}

        <section className="sec" aria-labelledby="tour-products">
          <h2 id="tour-products">{tr("tour.products")}</h2>
          {x.products.length ? (
            x.products.map((p) => {
              const img = p.cover?.kind === "photo" ? (p.cover.thumbUrl ?? p.cover.url) : p.posterUrl;
              return (
                <Link key={p.id} className="prod" href={`/${locale}/travel/${p.id}`} prefetch={false}>
                  {img ? (
                    // eslint-disable-next-line @next/next/no-img-element -- own /api/media thumbnail
                    <img src={img} alt="" loading="lazy" decoding="async" />
                  ) : (
                    <span className="noph" aria-hidden="true" />
                  )}
                  <span>
                    <b lang={p.text.lang}>{p.text.title}</b>
                    <span className="price" style={{ fontSize: 15 }}>
                      {p.price ? tr("travel.priceUnit", { amount: readableWon(p.price, locale), unit: tr(`travel.unit.${p.unit}` as MsgKey) }) : tr("price.negotiable")}
                    </span>
                    {p.days ? <span className="fine"> · {tr("travel.daysValue", { n: p.days })}</span> : null}
                  </span>
                </Link>
              );
            })
          ) : (
            <p className="fine">{tr("tour.noProducts")}</p>
          )}
        </section>

        {(x.agency || x.contact) && (
          <section className="sec">
            <h2>{tr("tour.contact")}</h2>
            <Kv rows={[[tr("tour.agency"), x.agency?.name ?? ""], [tr("tour.staff"), x.contact?.staffName ?? ""], [tr("tour.wechat"), wechat ? <span translate="no">{wechat}</span> : ""]]} />
            {x.agency?.linkUrl && x.agency.linkUrl !== x.linkUrl && <ExternalLinkButton url={x.agency.linkUrl} locale={locale} labelKey="link.agency" />}
            {wechat && (
              <>
                <p className="fine">{tr("tour.wechatHint")}</p>
                <CopyButton value={wechat} label={tr("tour.copyWechat")} done={tr("common.copied")} failed={tr("common.copyFail")} />
              </>
            )}
          </section>
        )}
      </main>
    </>
  );
}
