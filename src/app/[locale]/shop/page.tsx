import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { formatWon } from "@/lib/money";
import { isLocale, pick, t, translator, type Locale } from "@/i18n";
import { Footer, Header } from "@/components/customer/Header";
import { EmptyState, FeedFallback } from "@/components/customer/Feed";
import { IntentButton } from "@/components/customer/IntentButton";
import { INQUIRY_KEYS } from "@/components/customer/inquiry-keys";
import { LinkChips, isId, listCards, one, type ShopCard } from "@/components/customer/content";

export async function generateMetadata({ params }: PageProps<"/[locale]/shop">): Promise<Metadata> {
  const { locale } = await params;
  return isLocale(locale) ? { title: t(locale, "shop.title") } : {};
}

const CATS = ["luxury", "living", "special"] as const;
const CONDS = ["NEW", "USED"] as const;
type Cat = (typeof CATS)[number];

/** 购物 tab: 名品 / 生活用品 / SPECIAL OFFER chips, 全部 / 全新 / 二手 chips (not for SPECIAL OFFER), 2-column grid, 我要卖. */
export default async function ShopPage({ params, searchParams }: PageProps<"/[locale]/shop">) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const tr = translator(locale);
  return (
    <>
      <Header locale={locale} active="shop" />
      <main id="main">
        <Suspense fallback={<FeedFallback locale={locale} />}>
          <ShopBody locale={locale} searchParams={searchParams} />
        </Suspense>
        <div className="sellrow">
          <IntentButton
            variant="inline" anchor="sell" className="pill add" kind="SELL_REQUEST" locale={locale} backHref={`/${locale}/shop`}
            s={{ cta: tr("shop.sellBtn"), hint: "", title: tr("inq.title.SELL_REQUEST"), close: tr("inq.close") }}
            form={pick(locale, INQUIRY_KEYS)}
          />
        </div>
      </main>
      <Footer locale={locale} />
    </>
  );
}

async function ShopBody({ locale, searchParams }: { locale: Locale; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  await connection();
  const tr = translator(locale);
  const cat: Cat = (CATS as readonly string[]).includes(one(sp.cat) ?? "") ? (one(sp.cat) as Cat) : "luxury";
  const condRaw = one(sp.cond);
  const cond = cat !== "special" && (CONDS as readonly string[]).includes(condRaw ?? "") ? condRaw! : null;
  const cursor = isId(one(sp.cursor)) ? one(sp.cursor) : undefined;
  const { items, nextCursor } = await listCards<ShopCard>("SHOP_ITEM", locale, { cat, cond: cond ?? undefined, cursor });
  const base = `/${locale}/shop`;
  const href = (c: Cat, cd: string | null) => `${base}?cat=${c}${cd ? `&cond=${cd}` : ""}`;
  return (
    <>
      <LinkChips label={tr("shop.catFilter")} current={cat} href={(k) => href((k ?? "luxury") as Cat, null)} items={CATS.map((c) => ({ key: c, label: tr(`shop.cat.${c}`) }))} />
      {cat !== "special" && (
        <LinkChips
          label={tr("shop.condFilter")} current={cond} allLabel={tr("shop.cond.all")} href={(k) => href(cat, k)}
          items={CONDS.map((c) => ({ key: c, label: tr(`shop.cond.${c}`) }))}
        />
      )}
      <div className="note">{tr(`shop.note.${cat}`)}</div>
      {items.length ? (
        <div className="grid">
          {items.map((x, i) => {
            const img = x.cover?.kind === "photo" ? (x.cover.thumbUrl ?? x.cover.url) : x.posterUrl;
            return (
              <Link key={x.id} className={`item${x.soldOut ? " sold" : ""}`} href={`/${locale}/shop/${x.id}`} prefetch={false}>
                <div className={img ? "im fit" : "im"} style={img ? ({ "--im": `url("${img}")` } as React.CSSProperties) : undefined}>
                  {img ? (
                    // eslint-disable-next-line @next/next/no-img-element -- own /api/media thumbnail
                    <img src={img} alt="" loading={i < 4 ? "eager" : "lazy"} decoding="async" />
                  ) : (
                    <span>{tr("feed.noMedia")}</span>
                  )}
                  {x.cond === "USED" && <span className="badge l">{tr("shop.cond.USED")}</span>}
                  {x.hasVideo && <span className="badge r">{tr("shop.videoBadge")}</span>}
                  {x.soldOut && <span className="badge so">{tr("shop.soldOut")}</span>}
                </div>
                <div className="t">
                  <span className="cond">
                    {x.cat === "special" ? tr("shop.cat.special") : tr(`shop.cond.${x.cond}`)} · {x.seller === "PLATFORM" ? tr("shop.platform") : tr("shop.user")}
                  </span>
                  <b lang={x.text.lang}>{x.text.title}</b>
                  <span className="money">{x.price ? formatWon(x.price) : tr("price.negotiable")}</span>
                </div>
              </Link>
            );
          })}
        </div>
      ) : (
        <EmptyState text={tr("shop.empty")} actions={[...(cond ? [{ href: href(cat, null), label: tr("empty.showAll"), primary: true }] : []), { href: `/${locale}/ask`, label: tr("empty.ask") }]} />
      )}
      {nextCursor && (
        <div style={{ padding: "16px 14px" }}>
          <Link className="go alt" href={`${href(cat, cond)}&cursor=${nextCursor}`}>{tr("feed.loadMore")}</Link>
        </div>
      )}
    </>
  );
}
