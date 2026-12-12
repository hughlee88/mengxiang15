import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { isLocale, pick, t, translator, type Locale, type MsgKey } from "@/i18n";
import { ApiError } from "@/server/errors";
import { getPublicContent } from "@/server/content/public";
import { Carousel } from "@/components/customer/Carousel";
import { CopyButton } from "@/components/customer/CopyButton";
import { ExternalLinkButton } from "@/components/customer/ExternalLink";
import { DetailSkeleton } from "@/components/customer/ListingDetail";
import { IntentButton } from "@/components/customer/IntentButton";
import { INQUIRY_KEYS } from "@/components/customer/inquiry-keys";
import { MapButtons } from "@/components/customer/MapButtons";
import { ContentHeader, Kv, Tags, extraText, slidesOf, type PartnerItem } from "@/components/customer/content";
import { partnerAreaLabel } from "@/lib/content-fields";

export async function generateMetadata({ params }: PageProps<"/[locale]/ad/[id]">): Promise<Metadata> {
  const { locale } = await params;
  return isLocale(locale) ? { title: t(locale, "ad.detailTitle") } : {};
}

/** 商家 detail: intro video + product photos, highlighted benefit, coupon code (copy), hours, address, map, WeChat → 咨询 (AD). */
export default function AdDetailPage({ params }: PageProps<"/[locale]/ad/[id]">) {
  return (
    <Suspense fallback={<DetailSkeleton />}>
      <Detail params={params} />
    </Suspense>
  );
}

async function load(id: string, locale: Locale): Promise<PartnerItem> {
  try {
    return (await getPublicContent("PARTNER", id, locale)) as unknown as PartnerItem;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) notFound();
    throw e;
  }
}

async function Detail({ params }: { params: PageProps<"/[locale]/ad/[id]">["params"] }) {
  const { locale, id } = await params;
  if (!isLocale(locale)) notFound();
  await connection();
  const x = await load(id, locale);
  const tr = translator(locale);
  const benefit = extraText(x, "benefit", tr);
  const benefitShort = x.extra.benefitShort ?? "";
  const areaLabel = partnerAreaLabel(x.area, locale);
  return (
    <>
      <ContentHeader locale={locale} back={`/${locale}/ad`} titleKey="ad.detailTitle" fav={{ type: "partner", id: x.id }} />
      <main id="main">
        <Carousel items={slidesOf(x.media, x.text.title)} slideLabel={tr("detail.slide", { n: "{n}", total: "{total}" })} />
        <section className="sec">
          <div className="fine">{tr(`ad.cat.${x.category}` as MsgKey)}{areaLabel ? ` · ${areaLabel}` : ""}</div>
          <h1 lang={x.text.lang} style={{ fontSize: 19, lineHeight: 1.3, margin: "4px 0 8px" }}>{x.text.title}</h1>
          <Tags tags={x.text.tags} lang={x.text.lang} />
          {x.text.desc && <p lang={x.text.lang} className="pre">{x.text.desc}</p>}
        </section>

        {(benefit || x.couponCode) && (
          <section className="sec" aria-labelledby="ad-benefit">
            <h2 id="ad-benefit">{tr("ad.benefit")}</h2>
            {benefit && (
              <div className="benefit" lang={x.extra.benefit ? x.text.lang : undefined}>
                {benefitShort && <b>{benefitShort}</b>}
                {benefit}
              </div>
            )}
            {x.couponCode && (
              <>
                <div className="coupon">
                  <span className="fine">{tr("ad.coupon")}</span>
                  <code translate="no">{x.couponCode}</code>
                  <CopyButton value={x.couponCode} label={tr("ad.copyCoupon")} done={tr("common.copied")} failed={tr("common.copyFail")} />
                </div>
                <p className="fine">{tr("ad.couponHint")}</p>
              </>
            )}
          </section>
        )}

        <section className="sec">
          <h2>{tr("ad.info")}</h2>
          <Kv
            rows={[
              [tr("ad.hours"), extraText(x, "openHours", tr)],
              [tr("ad.address"), extraText(x, "address", tr)],
              [tr("ad.phone"), x.phone ? <a href={`tel:${x.phone}`} translate="no">{x.phone}</a> : ""],
              [tr("ad.wechat"), x.wechatId ? <span translate="no">{x.wechatId}</span> : ""],
            ]}
          />
          {x.wechatId && (
            <div style={{ marginTop: 10 }}>
              <CopyButton value={x.wechatId} label={tr("ad.copyWechat")} done={tr("common.copied")} failed={tr("common.copyFail")} />
            </div>
          )}
          <MapButtons point={x.location} name={x.text.title} locale={locale} otherUrl={x.mapUrl} addressKo={x.addressKo} addressZh={x.addressZh} />
          <ExternalLinkButton url={x.linkUrl} locale={locale} />
        </section>
      </main>
      <IntentButton
        kind="AD" targetId={x.id} locale={locale} backHref={`/${locale}/ad`}
        s={{ cta: tr("ad.ask"), hint: tr("ad.askHint"), title: tr("inq.title.AD"), close: tr("inq.close") }}
        form={pick(locale, INQUIRY_KEYS)}
      />
    </>
  );
}
