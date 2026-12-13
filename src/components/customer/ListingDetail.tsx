import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import {
  DEAL_TYPES, DIRECTIONS, LEGAL_FIELDS, OBJ_TYPES, OFFICE_FIELDS, estFieldsFor, mediaCategoriesFor,
  type DefectLevel, type MediaCategory,
} from "@/lib/listing-fields";
import { pick, translator, type Locale, type MsgKey } from "@/i18n";
import { ApiError } from "@/server/errors";
import { getPublicListing, listSimilarPublicListings } from "@/server/listings/service";
import { Carousel, type CarouselItem } from "./Carousel";
import { ExternalLinkButton } from "./ExternalLink";
import { Gallery, type DefectItem, type GalleryGroup } from "./Gallery";
import { IntentButton } from "./IntentButton";
import { INQUIRY_KEYS } from "./inquiry-keys";
import { BackLink } from "./BackLink";
import { IconBack, IconClock, IconPin } from "./icons";
import { FactsRow, OfficeBadge } from "./ListingBits";
import { locationLine } from "./ListingPost";
import { LangMenu } from "./LangMenu";
import { MapButtons } from "./MapButtons";
import { FavoriteSlot } from "./MyPageFavorite";
import { CnyRef } from "./CnyRef";
import { priceLine, stayChip, subLabel, wonFor } from "./format";
import type { PublicCard, PublicListing } from "./types";

/** value "" → row hidden · original → Korean official text shown in parentheses (zh-CN) */
type Row = [label: string, value: string, original?: string];

export function DetailHeader({ locale }: { locale: Locale }) {
  const tr = translator(locale);
  return (
    <header className="shh top">
      <BackLink fallback={`/${locale}`} label={tr("nav.back")}>
        <IconBack />
      </BackLink>
      <span className="shh-t">{tr("detail.title")}</span>
      <LangMenu locale={locale} />
    </header>
  );
}

/** 4:5 placeholder while the listing streams in (no text: the header above is already localized). */
export function DetailSkeleton() {
  return <div className="carousel" aria-busy="true" role="status" />;
}

function Kv({ rows, className }: { rows: Row[]; className?: string }) {
  const r = rows.filter(([, v]) => v !== "");
  if (!r.length) return null;
  return (
    <dl className={className ? `kv ${className}` : "kv"}>
      {r.map(([k, v, orig]) => (
        <div key={k} style={{ display: "contents" }}>
          <dt>{k}</dt>
          <dd>
            {orig && v !== orig ? (
              <>
                {v} <span className="orig" lang="ko">({orig})</span>
              </>
            ) : orig ? (
              <span lang="ko">{orig}</span>
            ) : (
              v
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Label for a legal/office/est field: ko → listing-fields ko, zh-CN → dictionary (zh copy reviewed in i18n files). */
function fieldLabel(locale: Locale, def: { ko: string; zh: string }, enKey: MsgKey): string {
  if (locale === "ko") return def.ko.replace(/\((원|원\/월)\)$/, "");
  return translator(locale)(enKey);
}

function enumLabel(locale: Locale, table: Record<string, { ko: string; zh: string }>, prefix: "obj" | "deal" | "dir", v: string | null): string {
  if (!v) return "";
  if (locale === "ko") return table[v]?.ko ?? v;
  return translator(locale)(`${prefix}.${v}` as MsgKey);
}

/**
 * Free-text value for the customer language (server already localized it):
 *  - translation + Korean original for official text (legal.addr, office.*) → "value (original)"
 *  - translation missing: official text → the original only; anything else → "ask the broker" placeholder
 */
function textCell(l: PublicListing, key: string, v: string | number | null | undefined, tr: ReturnType<typeof translator>): [string, string?] {
  const orig = (l.originals as Record<string, string>)[key];
  const val = v === null || v === undefined ? "" : String(v);
  if (orig) return [val || orig, orig];
  if (!val && l.untranslated.includes(key)) return [tr("detail.askBroker")];
  return [val];
}

function legalRows(l: PublicListing, locale: Locale): Row[] {
  const tr = translator(locale);
  const g = l.legal;
  const building = l.ptype !== "land";
  const sale = g.dealType === "SALE";
  return LEGAL_FIELDS.filter((f) => building || !f.buildingOnly)
    .filter((f) => !(f.key === "sale" && !sale) && !((f.key === "rent" || f.key === "deposit") && sale))
    .map((f): Row => {
      const v = g[f.key];
      let s = "";
      if (f.key === "objType") s = enumLabel(locale, OBJ_TYPES, "obj", g.objType);
      else if (f.key === "dealType") s = enumLabel(locale, DEAL_TYPES, "deal", g.dealType);
      else if (f.key === "direction") s = enumLabel(locale, DIRECTIONS, "dir", g.direction);
      else if (f.type === "money") s = v === null || v === undefined ? "" : wonFor(locale)(v as number);
      else if (f.type === "t") return [fieldLabel(locale, f, `legal.${f.key}`), ...textCell(l, `legal.${f.key}`, v as string | null, tr)];
      else s = v === null || v === undefined ? "" : String(v);
      return [fieldLabel(locale, f, `legal.${f.key}`), s];
    });
}

function mediaLabel(l: PublicListing, k: MediaCategory, locale: Locale): string {
  const tr = translator(locale);
  if (l.ptype === "land" && k === "exterior") return tr("media.exteriorLand");
  return tr(`media.${k}`);
}

export async function ListingDetail({ locale, id }: { locale: Locale; id: string }) {
  await connection();
  const tr = translator(locale);
  let l: PublicListing;
  try {
    l = await getPublicListing(id, locale);
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) notFound();
    throw e;
  }
  const title = l.text.title;
  const [p1, p2] = priceLine({ sec: l.sec, dealType: l.legal.dealType, deposit: l.legal.deposit, rent: l.legal.rent, sale: l.legal.sale }, tr, locale);
  const won = wonFor(locale);
  const similar = await listSimilarPublicListings({ id: l.id, sec: l.sec, area: l.area, minMonths: l.terms.minMonths }, locale);
  const office = l.office.name || l.originals["office.name"] || tr("feed.partnerOffice");
  const officeLang = l.office.name ? undefined : l.originals["office.name"] ? "ko" : undefined;
  const by = (k: MediaCategory) => l.media.filter((m) => m.category === k);
  const firstPhoto = l.media.find((m) => m.kind === "photo" && m.category !== "defects")?.url ?? null;

  // top carousel: videos (main + extra); falls back to photos when there is no video
  const videos = [...by("main"), ...by("extra")];
  const cats = mediaCategoriesFor(l).filter((k) => !["main", "extra", "defects"].includes(k) && (l.sec === "rent" || !k.startsWith("map")));
  const carousel: CarouselItem[] = (videos.length ? videos : cats.flatMap(by)).map((m) => ({
    id: m.id, kind: m.kind as "photo" | "video", url: m.url, thumb: m.kind === "photo" ? m.thumbUrl : null, poster: m.thumbUrl ?? firstPhoto, alt: `${title} · ${mediaLabel(l, m.category as MediaCategory, locale)}`,
    caption: m.kind === "photo" ? mediaLabel(l, m.category as MediaCategory, locale) : undefined,
    isReference: m.isReference,
  }));
  const groups: GalleryGroup[] = videos.length
    ? cats
        .map((k) => ({ k, ms: by(k).filter((m) => m.kind === "photo") }))
        .filter((x) => x.ms.length)
        .map(({ k, ms }) => ({
          key: k, label: mediaLabel(l, k, locale), count: tr("detail.photoCount", { n: ms.length }),
          items: ms.map((m, i) => ({ id: m.id, url: m.url, thumb: m.thumbUrl, alt: `${mediaLabel(l, k, locale)} ${i + 1}`, isReference: m.isReference })),
        }))
    : [];
  const defects: DefectItem[] = by("defects").map((m) => {
    const level = (m.defectLevel ?? "minor") as DefectLevel;
    return { id: m.id, url: m.url, thumb: m.thumbUrl, level, levelLabel: tr(`detail.defectLevel.${level}`), note: m.note };
  });

  const T = l.terms;
  const hasTerms = !!(T.minMonths || T.maxPeople);
  const E = l.est as Record<string, string | number>;
  // 生活信息: only data the listing already has (distance / drive time to Dream Tower); nothing is inferred
  const life: { icon: "pin" | "clock"; text: string }[] = [];
  if (typeof E.km === "number") life.push({ icon: "pin", text: tr("life.km", { km: E.km }) });
  if (typeof E.min === "number") life.push({ icon: "clock", text: tr("life.min", { min: E.min }) });
  const maps = l.sec === "estate" ? (["mapWide", "mapDetail"] as const).map((k) => by(k)[0]).filter(Boolean) : [];
  const estRows: Row[] =
    l.sec === "estate"
      ? estFieldsFor(l)
          .filter((f) => f.key !== "km" && f.key !== "min")
          .map((f): Row =>
            f.type === "t"
              ? [fieldLabel(locale, f, `est.${f.key}` as MsgKey), ...textCell(l, `est.${f.key}`, E[f.key], tr)]
              : [fieldLabel(locale, f, `est.${f.key}` as MsgKey), E[f.key] === undefined ? "" : f.key === "landArea" ? `${E[f.key]}㎡` : String(E[f.key])],
          )
      : [];

  return (
    <>
      <main id="main">
        <Carousel items={carousel} slideLabel={tr("detail.slide", { n: "{n}", total: "{total}" })} refLabel={tr("media.reference")} />
        <section className="sec dtop">
          <div className="cm-titlerow">
            <div className="price">
              {p1}
              {p2 && <small> · {p2}</small>}
              {(() => {
                const monthly = l.legal.dealType !== "SALE" && (l.sec === "rent" || l.legal.dealType === "MONTHLY" || l.legal.dealType === "LEASE");
                return <CnyRef won={l.legal.dealType === "SALE" ? l.legal.sale : monthly ? l.legal.rent : l.legal.deposit} monthly={monthly} locale={locale} />;
              })()}
            </div>
            <FavoriteSlot type="listing" id={l.id} locale={locale} />
          </div>
          <h1 className="dttl" lang={l.text.lang}>{title}</h1>
          <FactsRow facts={l.legal} locale={locale} tr={tr} />
          <div className="fine">
            {subLabel(l, tr)} · {tr("detail.listingNo")} <span translate="no" className="num">{l.listingNo}</span>
          </div>
          {life.length > 0 && (
            <div className="life">
              <span className="life-h">{tr("life.title")}</span>
              {life.map((x) => (
                <span key={x.icon}>
                  {x.icon === "pin" ? <IconPin /> : <IconClock />}
                  {x.text}
                </span>
              ))}
            </div>
          )}
          <div className="dof">
            <span className="av" aria-hidden="true">{office.slice(0, 1)}</span>
            <b lang={officeLang}>{office}</b>
            {l.officeVerified && <OfficeBadge tr={tr} />}
          </div>
          {l.text.desc && <p lang={l.text.lang} style={{ whiteSpace: "pre-wrap" }}>{l.text.desc}</p>}
          {(stayChip({ sec: l.sec, minMonths: l.terms.minMonths }, tr) || l.text.tags.length > 0) && (
            <div className="tags" lang={l.text.lang}>
              {(() => {
                const s = stayChip({ sec: l.sec, minMonths: l.terms.minMonths }, tr);
                return s ? <span className={s.one ? "stay one" : "stay"} lang={locale}>{s.label}</span> : null;
              })()}
              {l.text.tags.map((tg) => (
                <span key={tg}>{tg}</span>
              ))}
            </div>
          )}
          <ExternalLinkButton url={l.linkUrl} locale={locale} />
        </section>

        <Gallery
          groups={groups}
          defects={defects}
          s={{ photos: tr("detail.photos"), enlarge: tr("detail.enlarge"), close: tr("detail.closeViewer"), viewer: tr("detail.viewer"), defects: tr("detail.defects"), asIs: tr("detail.defectAsIs"), ref: tr("media.reference") }}
        />

        {(l.location || l.addressKo) && (
          // exact point (staff-entered or geocoded from 소재지) + Korean map search / copy-address buttons (2026-12-12)
          <section className="sec" aria-labelledby="map-h">
            <h2 id="map-h">{tr("map.title")}</h2>
            <MapButtons point={l.location} name={title} locale={locale} addressKo={l.addressKo} addressZh={l.addressZh} />
          </section>
        )}

        {l.sec === "estate" && (estRows.some(([, v]) => v) || E.km || maps.length > 0) && (
          <section className="sec">
            <h2>{tr("detail.location")}</h2>
            {maps.map((m) => (
              // eslint-disable-next-line @next/next/no-img-element -- own /api/media
              <img key={m!.id} src={m!.url} alt={mediaLabel(l, m!.category as MediaCategory, locale)} loading="lazy" style={{ width: "100%", borderRadius: 10, marginBottom: 8 }} />
            ))}
            <Kv rows={estRows} />
            {l.ptype === "land" && (
              <div className="warn" style={{ margin: "12px 0 0", display: "grid", gap: 8 }}>
                <span>{tr("detail.landReport")}</span>
                <IntentButton
                  variant="inline" anchor="report" className="go alt" kind="LAND_REPORT" listingId={l.id} locale={locale} backHref={`/${locale}/estate`}
                  s={{ cta: tr("detail.landReportBtn"), hint: tr("inq.landReportHint"), title: tr("inq.title.LAND_REPORT"), close: tr("inq.close") }}
                  form={pick(locale, INQUIRY_KEYS)}
                />
              </div>
            )}
          </section>
        )}

        {hasTerms && (
          <section className="sec">
            <h2>{tr("detail.terms")}</h2>
            <Kv
              rows={[
                [tr("detail.minMonths"), T.minMonths ? tr("detail.minMonthsValue", { n: T.minMonths }) : ""],
                [tr("detail.maxPeople"), T.maxPeople ? tr("detail.maxPeopleValue", { n: T.maxPeople }) : ""],
              ]}
            />
            {T.maxPeople ? (
              <p>{T.extraOk ? tr("detail.extraOk", { fee: T.extraFee ? won(T.extraFee) : tr("price.negotiable") }) : tr("detail.extraNo")}</p>
            ) : null}
            {T.penalty ? <p>{tr("detail.penalty", { fee: won(T.penalty) })}</p> : null}
          </section>
        )}

        <section className="sec" aria-labelledby="legal-h">
          <div className="lcard">
            <div className="lcard-h">
              <h2 id="legal-h">{tr("detail.legal")}</h2>
              <p className="fine">{tr("detail.legalSub")}</p>
            </div>
            <Kv className="lkv" rows={legalRows(l, locale)} />
            <div className="lcard-sub">
              <h3>{tr("detail.office")}</h3>
              {l.officeVerified && <OfficeBadge tr={tr} />}
            </div>
            <Kv
              className="lkv"
              rows={OFFICE_FIELDS.map((f): Row =>
                f.key === "name" || f.key === "addr" || f.key === "brokerName"
                  ? [fieldLabel(locale, f, `office.${f.key}`), ...textCell(l, `office.${f.key}`, l.office[f.key], tr)]
                  : [fieldLabel(locale, f, `office.${f.key}`), l.office[f.key] ?? ""],
              )}
            />
            <p className="fine lcard-f">{tr("detail.legalFoot")}</p>
          </div>
        </section>

        {similar.length > 0 && <Similar cards={similar} locale={locale} />}
      </main>
      <IntentButton
        s={{ cta: tr("detail.submitIntent"), hint: tr("detail.intentHint"), title: tr(l.sec === "rent" ? "inq.title.RENT" : "inq.title.ESTATE"), close: tr("inq.close") }}
        form={pick(locale, INQUIRY_KEYS)}
        kind={l.sec === "rent" ? "RENT" : "ESTATE"}
        listingId={l.id}
        locale={locale}
        backHref={l.sec === "rent" ? `/${locale}` : `/${locale}/estate`}
        price={{ main: p1, sub: p2 || undefined }}
        terms={{
          minMonths: T.minMonths ?? null,
          maxPeople: T.maxPeople ?? null,
          extraOk: T.extraOk ?? null,
          extraFee: T.extraFee ? won(T.extraFee) : tr("price.negotiable"),
          penalty: T.penalty ? won(T.penalty) : null,
        }}
      />
    </>
  );
}


/** 相似房源: up to 3 compact rows (thumbnail · price · title · place), same section / area first. */
function Similar({ cards, locale }: { cards: PublicCard[]; locale: Locale }) {
  const tr = translator(locale);
  return (
    <section className="sec" aria-labelledby="sim-h">
      <h2 id="sim-h">{tr("detail.similar")}</h2>
      <ul className="sim">
        {cards.map((c) => {
          const [p1] = priceLine(c, tr, locale);
          const stay = stayChip(c, tr);
          return (
            <li key={c.id}>
              <Link href={`/${locale}/listings/${c.id}`} prefetch={false}>
                {c.thumb ? (
                  // eslint-disable-next-line @next/next/no-img-element -- own /api/media thumbnail
                  <img src={c.thumb.url} alt="" loading="lazy" decoding="async" />
                ) : (
                  <span className="noph" aria-hidden="true" />
                )}
                <span className="sim-t">
                  <b className="price">{p1}</b>
                  <span className="rttl" lang={c.text.lang}>{c.text.title}</span>
                  <small>
                    {stay ? `${stay.label} · ` : ""}
                    {locationLine(c, locale)}
                  </small>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
