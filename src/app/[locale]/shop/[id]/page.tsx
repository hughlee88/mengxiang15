import { readableWon } from "@/components/customer/format";
import { CnyRef } from "@/components/customer/CnyRef";
import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { isLocale, pick, t, translator, type Locale } from "@/i18n";
import { ApiError } from "@/server/errors";
import { getPublicContent } from "@/server/content/public";
import { Carousel } from "@/components/customer/Carousel";
import { DetailSkeleton } from "@/components/customer/ListingDetail";
import { IntentButton } from "@/components/customer/IntentButton";
import { INQUIRY_KEYS } from "@/components/customer/inquiry-keys";
import { ExternalLinkButton } from "@/components/customer/ExternalLink";
import { ContentHeader, Tags, extraText, slidesOf, type ShopItem } from "@/components/customer/content";

export async function generateMetadata({ params }: PageProps<"/[locale]/shop/[id]">): Promise<Metadata> {
  const { locale } = await params;
  return isLocale(locale) ? { title: t(locale, "shop.detailTitle") } : {};
}

/** 购物 item detail: photos / video, price, condition, defects (used), authenticity note (luxury), 咨询购买 (SHOP inquiry). */
export default function ShopItemPage({ params }: PageProps<"/[locale]/shop/[id]">) {
  return (
    <Suspense fallback={<DetailSkeleton />}>
      <Detail params={params} />
    </Suspense>
  );
}

async function load(id: string, locale: Locale): Promise<ShopItem> {
  try {
    return (await getPublicContent("SHOP_ITEM", id, locale)) as unknown as ShopItem;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) notFound();
    throw e;
  }
}

async function Detail({ params }: { params: PageProps<"/[locale]/shop/[id]">["params"] }) {
  const { locale, id } = await params;
  if (!isLocale(locale)) notFound();
  await connection();
  const x = await load(id, locale);
  const tr = translator(locale);
  const back = `/${locale}/shop?cat=${x.cat}`;
  const defect = x.cond === "USED" ? extraText(x, "defect", tr) : "";
  return (
    <>
      <ContentHeader locale={locale} back={back} titleKey="shop.detailTitle" fav={{ type: "shop", id: x.id }} />
      <main id="main">
        <div className="fitwhole">
          <Carousel items={slidesOf(x.media, x.text.title)} slideLabel={tr("detail.slide", { n: "{n}", total: "{total}" })} />
        </div>
        <section className="sec">
          <span className="cond">
            {tr(`shop.cat.${x.cat}`)} · {tr(`shop.cond.${x.cond}`)} · {x.seller === "PLATFORM" ? tr("shop.platform") : tr("shop.user")}
          </span>
          <h1 lang={x.text.lang} style={{ fontSize: 19, lineHeight: 1.3, margin: "4px 0 6px" }}>{x.text.title}</h1>
          <div className="price">
            {x.price ? readableWon(x.price, locale) : tr("price.negotiable")} {x.soldOut && <small>· {tr("shop.soldOut")}</small>}
            <CnyRef won={x.price} locale={locale} />
          </div>
          {x.cat === "luxury" && x.authCertified && <span className="authb">{tr("shop.auth")}</span>}
          {x.text.desc && <p lang={x.text.lang} className="pre">{x.text.desc}</p>}
          <Tags tags={x.text.tags} lang={x.text.lang} />
          {defect && (
            <div className="warn" style={{ margin: "10px 0 0" }}>
              <b style={{ display: "block" }}>{tr("shop.defect")}</b>
              <span lang={x.extra.defect ? x.text.lang : undefined} className="pre">{defect}</span>
            </div>
          )}
          {x.cat === "luxury" && x.authCertified && <p className="fine">{tr("shop.authNote")}</p>}
          <ExternalLinkButton url={x.linkUrl} locale={locale} />
        </section>
      </main>
      <IntentButton
        kind="SHOP" targetId={x.id} locale={locale} backHref={back}
        s={{ cta: tr("shop.buy"), hint: tr("shop.buyHint"), title: tr("inq.title.SHOP"), close: tr("inq.close") }}
        form={pick(locale, INQUIRY_KEYS)}
        disabledLabel={x.soldOut ? tr("shop.soldOut") : undefined}
      />
    </>
  );
}
