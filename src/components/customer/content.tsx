/**
 * Customer views of 购物 / 景点 / 旅游产品 / 商家 content (server components). Data comes from the same public services as
 * /api/public/{shop|tours|travel-products|partners}: approved content, published text only (src/server/content/public.ts).
 */
import Link from "next/link";
import type { ContentType, ShopCategory } from "@/lib/content-fields";
import { translator, type Locale, type MsgKey } from "@/i18n";
import { listPublicContent } from "@/server/content/public";
import { FeedVideo } from "./FeedVideo";
import type { CarouselItem } from "./Carousel";
import { BackLink } from "./BackLink";
import { IconBack } from "./icons";
import { LangMenu } from "./LangMenu";
import type { FavoriteType } from "./FavoriteButton";
import { FavoriteSlot } from "./MyPageFavorite";

export interface PubMedia {
  id: string;
  category: string;
  kind: "photo" | "video";
  url: string;
  thumbUrl: string | null;
}
interface PubBase {
  type: ContentType;
  id: string;
  text: { lang: string; title: string; desc: string; tags: string[] };
  /** extra free-text in the customer language; null = Korean exists but no published translation */
  extra: Record<string, string | null>;
  untranslated: string[];
  /** optional external link of the business (normalized http(s) href); null = none */
  linkUrl: string | null;
}
interface CardBase extends PubBase {
  cover: PubMedia | null;
  posterUrl: string | null;
  hasVideo: boolean;
}
export interface ShopFields { cat: ShopCategory; cond: "NEW" | "USED"; price: number | null; soldOut: boolean; seller: "PLATFORM" | "USER"; official: boolean; authCertified: boolean }
/** exact map point of a tour / partner ({lat, lng} WGS-84); null = not entered */
export interface PlaceFields { location: { lat: number; lng: number } | null; addressKo: string | null; addressZh: string | null }
export interface TourFields extends PlaceFields { area: string | null; mapUrl: string | null; agency: { name: string; linkUrl: string | null } | null; contact: { staffName: string | null; wechatId: string | null } | null }
export interface TravelFields { tourId: string | null; price: number | null; unit: string; capacity: number | null; minPeople: number | null; days: number | null; agency: { name: string; linkUrl: string | null } | null }
export interface PartnerFields extends PlaceFields { area: string | null; category: string; phone: string | null; wechatId: string | null; couponCode: string | null; mapUrl: string | null }

export type ShopCard = CardBase & ShopFields;
export type TourCard = CardBase & TourFields;
export type TravelCard = CardBase & TravelFields;
export type PartnerCard = CardBase & PartnerFields;
export type ShopItem = PubBase & ShopFields & { media: PubMedia[] };
export type TourItem = PubBase & TourFields & { media: PubMedia[]; products: TravelCard[] };
export type TravelItem = PubBase & TravelFields & {
  media: PubMedia[];
  /** the linked public tour's place (title in the customer language, exact point, Korean address); null = none */
  tourPlace: ({ title: string; lang: string } & PlaceFields) | null;
};
export type PartnerItem = PubBase & PartnerFields & { media: PubMedia[] };

const ID_RE = /^[\w-]{1,40}$/;
export const isId = (v: unknown): v is string => typeof v === "string" && ID_RE.test(v);
export const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

/** list of public cards (the public service filters to approved content with customer text) */
export async function listCards<T>(type: ContentType, locale: Locale, params: Record<string, string | undefined>, take = 20) {
  const sp = new URLSearchParams({ lang: locale, take: String(take) });
  for (const [k, v] of Object.entries(params)) if (v) sp.set(k, v);
  const r = await listPublicContent(type, sp);
  return { items: r.items as unknown as T[], nextCursor: r.nextCursor };
}

/** extra value for display: translation, or "please ask" when only the Korean original exists */
export function extraText(item: Pick<PubBase, "extra">, key: string, tr: ReturnType<typeof translator>): string {
  const v = item.extra[key];
  if (v) return v;
  return v === null ? tr("common.askConsultant") : "";
}

/** media → carousel slides (videos first). Only the first slide loads full size; the others start as thumbnails. */
export function slidesOf(media: PubMedia[], alt: string, cats: string[] = ["video", "photo"]): CarouselItem[] {
  const firstPhoto = media.find((m) => m.kind === "photo");
  const ordered = cats.flatMap((c) => media.filter((m) => m.category === c));
  return ordered.map((m, i) => ({
    id: m.id, kind: m.kind, url: m.url, thumb: m.kind === "photo" ? m.thumbUrl : null,
    poster: m.kind === "video" ? (m.thumbUrl ?? firstPhoto?.thumbUrl ?? firstPhoto?.url ?? null) : null, alt: `${alt} ${i + 1}`,
  }));
}

/** sticky detail header: back link + title + language switcher */
export function ContentHeader({ locale, back, titleKey, fav }: { locale: Locale; back: string; titleKey: MsgKey; fav?: { type: FavoriteType; id: string } }) {
  const tr = translator(locale);
  return (
    <header className="shh top">
      <BackLink fallback={back} label={tr("nav.back")}>
        <IconBack />
      </BackLink>
      <span className="shh-t">{tr(titleKey)}</span>
      {fav && <FavoriteSlot type={fav.type} id={fav.id} locale={locale} />}
      <LangMenu locale={locale} />
    </header>
  );
}

/** Filter chips as links (work without JS, shareable). `current` null = "all". */
export function LinkChips({
  label, items, current, href, allLabel,
}: {
  label: string;
  items: { key: string; label: string }[];
  current: string | null;
  href: (key: string | null) => string;
  allLabel?: string;
}) {
  return (
    <nav className="chips" aria-label={label}>
      {allLabel !== undefined && (
        <Link className="pill" href={href(null)} prefetch={false} aria-current={current === null ? "true" : undefined}>
          {allLabel}
        </Link>
      )}
      {items.map((x) => (
        <Link key={x.key} className="pill" href={href(x.key)} prefetch={false} aria-current={current === x.key ? "true" : undefined}>
          {x.label}
        </Link>
      ))}
    </nav>
  );
}

/** 4:5 feed cover: video (poster first, plays only while visible) or photo; whole area links to the detail. */
export function CoverMedia({ card, href, label, priority, chip }: { card: CardBase; href: string; label: string; priority?: boolean; chip?: string }) {
  const c = card.cover;
  return (
    <div className="media">
      {c?.kind === "video" ? (
        <FeedVideo src={c.url} poster={card.posterUrl} label={label} />
      ) : c ? (
        // eslint-disable-next-line @next/next/no-img-element -- own /api/media, no image optimizer
        <img src={priority ? c.url : (c.thumbUrl ?? c.url)} alt={card.text.title} loading={priority ? "eager" : "lazy"} decoding="async" />
      ) : (
        <span className="nomedia" aria-hidden="true" />
      )}
      <Link prefetch={false} href={href} aria-label={label} style={{ position: "absolute", inset: 0 }} />
      {chip && <span className="chip">{chip}</span>}
    </div>
  );
}

export function Tags({ tags, lang }: { tags: string[]; lang: string }) {
  if (!tags.length) return null;
  return (
    <div className="tags" lang={lang}>
      {tags.map((t) => (
        <span key={t}>{t}</span>
      ))}
    </div>
  );
}

/** key/value rows; empty values are skipped */
export function Kv({ rows }: { rows: [string, React.ReactNode][] }) {
  const r = rows.filter(([, v]) => v !== "" && v !== null && v !== undefined);
  if (!r.length) return null;
  return (
    <dl className="kv">
      {r.map(([k, v]) => (
        <div key={k} style={{ display: "contents" }}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}
