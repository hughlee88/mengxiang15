import Link from "next/link";
import { connection } from "next/server";
import { PROPERTY_TYPES, RENT_AREAS, type PropertyType, type RentArea } from "@/lib/listing-fields";
import { pick, translator, type Locale } from "@/i18n";
import { pickToday } from "@/lib/listing-picks";
import { listPublicListings } from "@/server/listings/service";
import { priceLine, stayChip } from "./format";
import { RefTag } from "./ListingBits";
import { ListingPost, locationLine } from "./ListingPost";
import { FAVORITE_KEYS } from "./MyPageKeys";
import { featureEnabled } from "./MyPageFlag";
import type { PublicCard } from "./types";

const AREA_KEYS = Object.keys(RENT_AREAS) as RentArea[];
const isArea = (v: unknown): v is RentArea => typeof v === "string" && (AREA_KEYS as string[]).includes(v);
const PTYPE_KEYS = Object.keys(PROPERTY_TYPES) as PropertyType[];
const isPtype = (v: unknown): v is PropertyType => typeof v === "string" && (PTYPE_KEYS as string[]).includes(v);

/** 房产 tab filters: 公寓 / 独栋住宅 / 商住公寓 / 商铺 / 住宿设施 / 土地 and area — links (?ptype=&area=) */
export function EstateChips({ locale, ptype, area }: { locale: Locale; ptype: string | null; area: string | null }) {
  const tr = translator(locale);
  const pt = isPtype(ptype) ? ptype : null;
  const ar = isArea(area) ? area : null;
  const href = (p: string | null, a: string | null) => {
    const q = new URLSearchParams();
    if (p) q.set("ptype", p);
    if (a) q.set("area", a);
    const qs = q.toString();
    return `/${locale}/estate${qs ? `?${qs}` : ""}`;
  };
  return (
    <>
      <nav className="chips" aria-label={tr("estate.ptypeFilter")}>
        <Link className="pill" href={href(null, ar)} prefetch={false} aria-current={pt === null ? "true" : undefined}>{tr("estate.allTypes")}</Link>
        {PTYPE_KEYS.map((p) => (
          <Link key={p} className="pill" href={href(p, ar)} prefetch={false} aria-current={pt === p ? "true" : undefined}>{tr(`ptype.${p}`)}</Link>
        ))}
      </nav>
      <nav className="chips" aria-label={tr("estate.areaFilter")} style={{ paddingTop: 4 }}>
        <Link className="pill" href={href(pt, null)} prefetch={false} aria-current={ar === null ? "true" : undefined}>{tr("estate.allAreas")}</Link>
        {AREA_KEYS.map((a) => (
          <Link key={a} className="pill" href={href(pt, a)} prefetch={false} aria-current={ar === a ? "true" : undefined}>{tr(`area.${a}`)}</Link>
        ))}
      </nav>
    </>
  );
}

export interface EmptyAction { href: string; label: string; primary?: boolean }

/** Friendly empty state: a short message plus next-step buttons (show all / clear a filter / ask us). */
export function EmptyState({ text, actions }: { text: string; actions: EmptyAction[] }) {
  return (
    <div className="empty empty2" role="status">
      <p>{text}</p>
      {actions.length > 0 && (
        <div className="empty-acts">
          {actions.map((a) => (
            <Link key={a.href + a.label} className={a.primary ? "go" : "go ghost"} href={a.href} prefetch={false}>
              {a.label}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

/** rent feed URL: /{locale}?area=&m1=1 (area and the 1-month filter combine) */
function rentHref(locale: Locale, area: RentArea | null, oneMonth: boolean) {
  const q = new URLSearchParams();
  if (area) q.set("area", area);
  if (oneMonth) q.set("m1", "1");
  const qs = q.toString();
  return `/${locale}${qs ? `?${qs}` : ""}`;
}
const isOn = (v: unknown) => v === "1";

/**
 * 可租1个月 toggle + 全部 / 老衡洞 / 莲洞 / 其他 — links (?m1=1&area=) so the filters work without JS, combine and are
 * shareable. The 1-month toggle is accent-coloured so it never reads as one more area.
 */
export function AreaChips({ locale, area, oneMonth = false }: { locale: Locale; area: string | null; oneMonth?: boolean }) {
  const tr = translator(locale);
  const cur = isArea(area) ? area : null;
  return (
    <nav className="chips" aria-label={tr("area.filter")}>
      <Link className="pill m1" href={rentHref(locale, cur, !oneMonth)} prefetch={false} aria-current={oneMonth ? "true" : undefined}>
        {oneMonth && <IconOkSmall />}
        {tr("filter.oneMonth")}
      </Link>
      <span className="chips-sep" aria-hidden="true" />
      <Link className="pill" href={rentHref(locale, null, oneMonth)} aria-current={cur === null ? "true" : undefined}>
        {tr("area.all")}
      </Link>
      {AREA_KEYS.map((a) => (
        <Link key={a} className="pill" href={rentHref(locale, a, oneMonth)} aria-current={cur === a ? "true" : undefined}>
          {tr(`area.${a}`)}
        </Link>
      ))}
    </nav>
  );
}

const IconOkSmall = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" className="m1-ok"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
);

export function FeedFallback({ locale }: { locale: Locale }) {
  return (
    <div className="empty" role="status">
      {translator(locale)("feed.loading")}
    </div>
  );
}

/** 今日推荐: horizontal snap rail of up to 5 big cards (thumbnails only, lazy) above the first page of the rent feed. */
function TodayRail({ cards, locale }: { cards: PublicCard[]; locale: Locale }) {
  const tr = translator(locale);
  return (
    <section className="rail" aria-labelledby="rail-h">
      <h2 id="rail-h">{tr("rail.today")}</h2>
      <ul className="rail-s">
        {cards.map((c, i) => {
          const [p1] = priceLine(c, tr, locale);
          const stay = stayChip(c, tr);
          return (
            <li key={c.id}>
              <Link className="rcard" href={`/${locale}/listings/${c.id}`} prefetch={false}>
                <span className="rimg">
                  {c.thumb ? (
                    // eslint-disable-next-line @next/next/no-img-element -- own /api/media thumbnail
                    <img src={c.thumb.url} alt="" loading={i === 0 ? "eager" : "lazy"} decoding="async" />
                  ) : (
                    <span className="nomedia">{tr("feed.noMedia")}</span>
                  )}
                  {stay?.one && <span className="rstay">{stay.label}</span>}
                  {c.thumb?.isReference && <RefTag label={tr("media.reference")} />}
                </span>
                <span className="rtxt">
                  <b className="price">{p1}</b>
                  <span className="rttl" lang={c.text.lang}>{c.text.title}</span>
                  <small>{locationLine(c, locale)}</small>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * Public feed. Reads the DB at request time (approval changes show immediately) — always rendered inside a
 * <Suspense> boundary. Uses the same public service as GET /api/public/listings (approved + published text only).
 * Rent: ?area= and ?m1=1 (可租1个月) filters; the 今日推荐 rail on the first unfiltered page.
 */
export async function Feed({
  locale, sec, searchParams,
}: {
  locale: Locale;
  sec: "rent" | "estate";
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  await connection();
  const tr = translator(locale);
  const area = isArea(sp.area) ? sp.area : undefined;
  const ptype = sec === "estate" && isPtype(sp.ptype) ? sp.ptype : undefined;
  const oneMonth = sec === "rent" && isOn(sp.m1);
  const cursor = typeof sp.cursor === "string" && /^[\w-]{1,40}$/.test(sp.cursor) ? sp.cursor : undefined;
  const [{ items, nextCursor }, favOn] = await Promise.all([
    listPublicListings({ sec, area, ptype, oneMonth, lang: locale, take: 20, cursor }),
    featureEnabled("mypage"),
  ]);
  const cards = items.filter((x): x is NonNullable<typeof x> => !!x);
  const ask = { href: `/${locale}/ask`, label: tr("empty.ask") };
  if (!cards.length) {
    if (sec === "rent") {
      const actions: EmptyAction[] = [];
      if (area) actions.push({ href: rentHref(locale, null, oneMonth), label: tr("empty.allAreas"), primary: true });
      if (oneMonth) actions.push({ href: rentHref(locale, area ?? null, false), label: tr("empty.clearOneMonth"), primary: !area });
      actions.push(ask);
      return <EmptyState text={tr(area || oneMonth ? "rent.emptyFilter" : "rent.empty")} actions={actions} />;
    }
    const actions: EmptyAction[] = area || ptype ? [{ href: `/${locale}/estate`, label: tr("empty.allEstate"), primary: true }, ask] : [ask];
    return <EmptyState text={tr(area || ptype ? "estate.emptyFilter" : "estate.empty")} actions={actions} />;
  }
  const base = sec === "rent" ? `/${locale}` : `/${locale}/estate`;
  const q = new URLSearchParams();
  if (area) q.set("area", area);
  if (ptype) q.set("ptype", ptype);
  if (oneMonth) q.set("m1", "1");
  if (nextCursor) q.set("cursor", nextCursor);
  const picks = sec === "rent" && !area && !oneMonth && !cursor ? pickToday(cards, 5) : [];
  const fav = favOn ? pick(locale, FAVORITE_KEYS) : null;
  return (
    <>
      {picks.length >= 2 && <TodayRail cards={picks} locale={locale} />}
      {cards.map((c, i) => (
        <ListingPost key={c.id} card={c} locale={locale} priority={i === 0} fav={fav} />
      ))}
      {nextCursor && (
        <div style={{ padding: "16px 14px" }}>
          <Link className="go alt" href={`${base}?${q.toString()}`}>
            {tr("feed.loadMore")}
          </Link>
        </div>
      )}
    </>
  );
}
