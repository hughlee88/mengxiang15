import Link from "next/link";
import { translator, type Locale } from "@/i18n";
import { FavoriteButton } from "./FavoriteButton";
import { FeedVideo } from "./FeedVideo";
import { FactsRow, OfficeBadge, RefTag } from "./ListingBits";
import { IconPin } from "./icons";
import { priceLine, stayChip, subLabel } from "./format";
import type { FavoriteStrings } from "./MyPageKeys";
import type { PublicCard } from "./types";

/** "老衡洞 · 距梦想大厦 1.2km" — rent: area; estate: type · area · distance (only values that exist) */
export function locationLine(card: Pick<PublicCard, "sec" | "area" | "ptype" | "km">, locale: Locale): string {
  const tr = translator(locale);
  const parts = [subLabel(card, tr)];
  if (card.sec === "estate" && card.area) parts.push(tr(`area.${card.area}`));
  if (card.sec === "estate" && card.km) parts.push(tr("feed.kmFromTower", { km: card.km }));
  return parts.filter(Boolean).join(" · ");
}

/**
 * One feed post: office line (+ 已登记中介 badge) · rounded 4:5 media (♡ bottom-right, 参考图片 tag) · price ·
 * key facts · up to 4 keyword chips (minimum period first) · 2-line title · location + 提交意向. Server component.
 * `fav`: heart strings while the mypage feature is on (null → no heart).
 */
export function ListingPost({ card, locale, priority, fav }: { card: PublicCard; locale: Locale; priority?: boolean; fav?: FavoriteStrings | null }) {
  const tr = translator(locale);
  const href = `/${locale}/listings/${card.id}`;
  const [p1, p2] = priceLine(card, tr, locale);
  // translated office name; Korean official name when the translation is missing
  const office = card.officeName || card.officeNameOriginal || tr("feed.partnerOffice");
  const officeLang = card.officeName ? undefined : card.officeNameOriginal ? "ko" : undefined;
  const title = card.text.title;
  const cover = card.cover;
  const label = tr("feed.openDetail", { title });
  const stay = stayChip(card, tr);
  const tags = card.text.tags.slice(0, stay ? 3 : 4);
  const where = locationLine(card, locale);
  return (
    <article className="post" aria-label={title}>
      <header className="ph">
        <span className="av" aria-hidden="true">{office.slice(0, 1)}</span>
        <div className="ph-n">
          <b lang={officeLang}>{office}</b>
          {card.officeVerified && <OfficeBadge tr={tr} />}
        </div>
      </header>
      <div className="media">
        {cover?.kind === "video" ? (
          <FeedVideo src={cover.url} poster={card.posterUrl} label={label} />
        ) : cover ? (
          // eslint-disable-next-line @next/next/no-img-element -- own /api/media, no image optimizer
          <img src={cover.url} alt={title} loading={priority ? "eager" : "lazy"} decoding="async" />
        ) : (
          <span className="nomedia">{tr("feed.noMedia")}</span>
        )}
        {/* full-cover link above the media so a tap anywhere opens the detail page */}
        <Link prefetch={false} href={href} aria-label={label} className="cover-link" />
        {cover?.kind === "video" && <span className="chip">{tr("feed.videoChip")}</span>}
        {cover?.isReference && <RefTag label={tr("media.reference")} />}
        {fav && (
          <div className="fhw">
            <FavoriteButton type="listing" id={card.id} locale={locale} s={fav} variant="media" />
          </div>
        )}
      </div>
      <div className="cap">
        <div className="price">
          {p1}
          {p2 && <small> · {p2}</small>}
        </div>
        <FactsRow facts={card.facts} locale={locale} tr={tr} />
        {(stay || tags.length > 0) && (
          <div className="tags" lang={card.text.lang}>
            {/* max 4 keyword chips: the minimum rental period always comes first, highlighted */}
            {stay && <span className={stay.one ? "stay one" : "stay"} lang={locale}>{stay.label}</span>}
            {tags.map((tg) => (
              <span key={tg}>{tg}</span>
            ))}
          </div>
        )}
        <Link className="ttl" href={href} prefetch={false} lang={card.text.lang}>{title}</Link>
        <div className="cfoot">
          {where ? (
            <span className="loc">
              <IconPin />
              <span>{where}</span>
            </span>
          ) : <span />}
          <Link className="cta" href={`${href}#intent`} prefetch={false} aria-label={`${tr("detail.submitIntent")} · ${title}`}>
            {tr("detail.submitIntent")}
          </Link>
        </div>
      </div>
    </article>
  );
}
