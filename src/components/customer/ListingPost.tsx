import Link from "next/link";
import { translator, type Locale } from "@/i18n";
import { ExternalLinkSmall } from "./ExternalLink";
import { FeedVideo } from "./FeedVideo";
import { IconChat } from "./icons";
import { priceLine, stayChip, subLabel } from "./format";
import type { PublicCard } from "./types";

/** One feed post (demo postL): office header, 4:5 cover, actions, price/title/tags. Server component. */
export function ListingPost({ card, locale, priority }: { card: PublicCard; locale: Locale; priority?: boolean }) {
  const tr = translator(locale);
  const href = `/${locale}/listings/${card.id}`;
  const [p1, p2] = priceLine(card, tr);
  // translated office name; Korean official name when the translation is missing
  const office = card.officeName || card.officeNameOriginal || tr("feed.partnerOffice");
  const officeLang = card.officeName ? undefined : card.officeNameOriginal ? "ko" : undefined;
  const where = card.sec === "estate" && card.km ? " · " + tr("feed.kmFromTower", { km: card.km }) : "";
  const title = card.text.title;
  const cover = card.cover;
  const label = tr("feed.openDetail", { title });
  const stay = stayChip(card, tr);
  return (
    <article className="post" aria-label={title}>
      <header className="ph">
        <span className="av" aria-hidden="true">{office.slice(0, 1)}</span>
        <div>
          <b lang={officeLang}>{office}</b>
          <small>{subLabel(card, tr)}{where}</small>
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
        <Link prefetch={false} href={href} aria-label={label} style={{ position: "absolute", inset: 0 }} />
        {cover?.kind === "video" && <span className="chip">{tr("feed.videoChip")}</span>}
      </div>
      <div className="acts">
        <Link className="ib" href={href} prefetch={false} aria-label={label}>
          <IconChat />
        </Link>
        <Link className="cta" href={`${href}#intent`} prefetch={false}>
          {tr("detail.submitIntent")}
        </Link>
      </div>
      <div className="cap">
        <div className="price">
          {p1} {p2 && <small>{p2}</small>}
        </div>
        <p className="ttl" lang={card.text.lang}>{title}</p>
        {(stay || card.text.tags.length > 0) && (
          <div className="tags" lang={card.text.lang}>
            {/* 4 keyword blocks: the minimum rental period always comes first, highlighted */}
            {stay && <span className={stay.one ? "stay one" : "stay"} lang={locale}>{stay.label}</span>}
            {card.text.tags.slice(0, stay ? 3 : 4).map((tg) => (
              <span key={tg}>{tg}</span>
            ))}
          </div>
        )}
        <Link className="more" href={href} prefetch={false}>
          {tr("feed.more")}
        </Link>
        <ExternalLinkSmall url={card.linkUrl} locale={locale} />
      </div>
    </article>
  );
}
