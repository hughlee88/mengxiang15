import { readableWon } from "@/components/customer/format";
import { CnyRef } from "@/components/customer/CnyRef";
import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { isLocale, pick, t, translator, type Locale, type MsgKey } from "@/i18n";
import { ApiError } from "@/server/errors";
import { getPublicContent } from "@/server/content/public";
import { getDb } from "@/server/db";
import { getSetting } from "@/server/settings";
import { policyLines } from "@/server/travel/policy";
import { Carousel } from "@/components/customer/Carousel";
import { DetailSkeleton } from "@/components/customer/ListingDetail";
import { IntentButton } from "@/components/customer/IntentButton";
import { INQUIRY_KEYS } from "@/components/customer/inquiry-keys";
import { ExternalLinkButton } from "@/components/customer/ExternalLink";
import { MapButtons } from "@/components/customer/MapButtons";
import { ContentHeader, Kv, Tags, extraText, slidesOf, type TravelItem } from "@/components/customer/content";

export async function generateMetadata({ params }: PageProps<"/[locale]/travel/[id]">): Promise<Metadata> {
  const { locale } = await params;
  return isLocale(locale) ? { title: t(locale, "travel.detailTitle") } : {};
}

/** 旅游产品 detail: price / unit, days, group size, itinerary, inclusions, meeting point, system cancellation policy → 预约咨询 (TOUR inquiry). */
export default function TravelPage({ params }: PageProps<"/[locale]/travel/[id]">) {
  return (
    <Suspense fallback={<DetailSkeleton />}>
      <Detail params={params} />
    </Suspense>
  );
}

async function load(id: string, locale: Locale): Promise<TravelItem> {
  try {
    return (await getPublicContent("TRAVEL_PRODUCT", id, locale)) as unknown as TravelItem;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) notFound();
    throw e;
  }
}

const SECTIONS = ["schedule", "inclusions", "exclusions", "meetingPoint"] as const;

async function Detail({ params }: { params: PageProps<"/[locale]/travel/[id]">["params"] }) {
  const { locale, id } = await params;
  if (!isLocale(locale)) notFound();
  await connection();
  const x = await load(id, locale);
  const tr = translator(locale);
  // agency products (2026-12-09): the agency contacts the customer and collects the full price; fixed refund policy
  const policy = x.agency ? policyLines(await getSetting(getDb(), "travel.booking.policy"), locale) : null;
  const back = x.tourId ? `/${locale}/tour/${x.tourId}` : `/${locale}/tour`;
  const people =
    x.minPeople && x.capacity ? tr("travel.peopleRange", { min: x.minPeople, max: x.capacity })
      : x.minPeople ? tr("travel.peopleMin", { n: x.minPeople })
        : x.capacity ? tr("travel.peopleMax", { n: x.capacity }) : "";
  return (
    <>
      <ContentHeader locale={locale} back={back} titleKey="travel.detailTitle" fav={{ type: "travel", id: x.id }} />
      <main id="main">
        <Carousel items={slidesOf(x.media, x.text.title)} slideLabel={tr("detail.slide", { n: "{n}", total: "{total}" })} />
        <section className="sec">
          <h1 lang={x.text.lang} style={{ fontSize: 19, lineHeight: 1.3, margin: "0 0 6px" }}>{x.text.title}</h1>
          <div className="price">{x.price ? tr("travel.priceUnit", { amount: readableWon(x.price, locale), unit: tr(`travel.unit.${x.unit}` as MsgKey) }) : tr("price.negotiable")}<CnyRef won={x.price} locale={locale} /></div>
          <Tags tags={x.text.tags} lang={x.text.lang} />
          <div style={{ marginTop: 10 }}>
            <Kv
              rows={[
                [tr("travel.days"), x.days ? tr("travel.daysValue", { n: x.days }) : ""],
                [tr("travel.people"), people],
                [tr("tour.agency"), x.agency?.name ?? ""],
                [tr("travel.tour"), x.tourId ? <Link href={back} prefetch={false}>{tr("tour.detailTitle")} ›</Link> : ""],
              ]}
            />
          </div>
          {x.text.desc && <p lang={x.text.lang} className="pre">{x.text.desc}</p>}
          <ExternalLinkButton url={x.linkUrl} locale={locale} />
          {x.agency?.linkUrl && x.agency.linkUrl !== x.linkUrl && <ExternalLinkButton url={x.agency.linkUrl} locale={locale} labelKey="link.agency" />}
        </section>
        {x.tourPlace && (
          <section className="sec">
            <h2>{tr("travel.tourPlace")}</h2>
            <p lang={x.tourPlace.lang} style={{ margin: 0 }}>{x.tourPlace.title}</p>
            <MapButtons point={x.tourPlace.location} name={x.tourPlace.title} locale={locale} addressKo={x.tourPlace.addressKo} addressZh={x.tourPlace.addressZh} />
          </section>
        )}
        {SECTIONS.map((k) => {
          const v = extraText(x, k, tr);
          if (!v) return null;
          return (
            <section className="sec" key={k}>
              <h2>{tr(`travel.${k}`)}</h2>
              <p className="pre" lang={x.extra[k] ? x.text.lang : undefined}>{v}</p>
            </section>
          );
        })}
        {policy && (
          <section className="sec" id="cancel-policy">
            <h2>{tr("travel.policyTitle")}</h2>
            <ul className="policy">{policy.map((l) => <li key={l}>{l}</li>)}</ul>
            <p className="fine" style={{ margin: "6px 0 0" }}>{tr("travel.policyNote")}</p>
          </section>
        )}
      </main>
      <IntentButton
        kind="TOUR" targetId={x.id} locale={locale} backHref={back}
        tour={{ minPeople: x.minPeople, capacity: x.capacity, agencyName: x.agency?.name ?? null, policy }}
        s={{ cta: tr("travel.book"), hint: tr(x.agency ? "travel.bookHintAgency" : "travel.bookHint"), title: tr("inq.title.TOUR"), close: tr("inq.close") }}
        form={pick(locale, INQUIRY_KEYS)}
      />
    </>
  );
}
