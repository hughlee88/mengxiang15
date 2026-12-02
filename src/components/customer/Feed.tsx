import Link from "next/link";
import { connection } from "next/server";
import { PROPERTY_TYPES, RENT_AREAS, type PropertyType, type RentArea } from "@/lib/listing-fields";
import { translator, type Locale } from "@/i18n";
import { listPublicListings } from "@/server/listings/service";
import { ListingPost } from "./ListingPost";

const AREA_KEYS = Object.keys(RENT_AREAS) as RentArea[];
const isArea = (v: unknown): v is RentArea => typeof v === "string" && (AREA_KEYS as string[]).includes(v);
const PTYPE_KEYS = Object.keys(PROPERTY_TYPES) as PropertyType[];
const isPtype = (v: unknown): v is PropertyType => typeof v === "string" && (PTYPE_KEYS as string[]).includes(v);

/** 房产 tab filters: 公寓 / 独栋住宅 / 商住公寓 / 商铺 / 土地 and area — links (?ptype=&area=) */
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

/** 全部 / 老衡洞 / 莲洞 / 其他 — links (?area=) so the filter works without JS and is shareable. */
export function AreaChips({ locale, area }: { locale: Locale; area: string | null }) {
  const tr = translator(locale);
  const cur = isArea(area) ? area : null;
  return (
    <nav className="chips" aria-label={tr("area.filter")}>
      <Link className="pill" href={`/${locale}`} aria-current={cur === null ? "true" : undefined}>
        {tr("area.all")}
      </Link>
      {AREA_KEYS.map((a) => (
        <Link key={a} className="pill" href={`/${locale}?area=${a}`} aria-current={cur === a ? "true" : undefined}>
          {tr(`area.${a}`)}
        </Link>
      ))}
    </nav>
  );
}

export function FeedFallback({ locale }: { locale: Locale }) {
  return (
    <div className="empty" role="status">
      {translator(locale)("feed.loading")}
    </div>
  );
}

/**
 * Public feed. Reads the DB at request time (approval changes show immediately) — always rendered inside a
 * <Suspense> boundary. Uses the same public service as GET /api/public/listings (approved + published text only).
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
  const cursor = typeof sp.cursor === "string" && /^[\w-]{1,40}$/.test(sp.cursor) ? sp.cursor : undefined;
  const { items, nextCursor } = await listPublicListings({ sec, area, ptype, lang: locale, take: 20, cursor });
  const cards = items.filter((x): x is NonNullable<typeof x> => !!x);
  if (!cards.length) return <div className="empty">{tr(sec === "rent" ? "rent.empty" : area || ptype ? "estate.emptyFilter" : "estate.empty")}</div>;
  const base = sec === "rent" ? `/${locale}` : `/${locale}/estate`;
  const q = new URLSearchParams();
  if (area) q.set("area", area);
  if (ptype) q.set("ptype", ptype);
  if (nextCursor) q.set("cursor", nextCursor);
  return (
    <>
      {cards.map((c, i) => (
        <ListingPost key={c.id} card={c} locale={locale} priority={i === 0} />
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
