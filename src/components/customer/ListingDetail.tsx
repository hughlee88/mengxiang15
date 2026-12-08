import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import {
  DEAL_TYPES, DIRECTIONS, LEGAL_FIELDS, OBJ_TYPES, OFFICE_FIELDS, estFieldsFor, mediaCategoriesFor,
  type DefectLevel, type MediaCategory,
} from "@/lib/listing-fields";
import { formatWon } from "@/lib/money";
import { pick, translator, type Locale, type MsgKey } from "@/i18n";
import { ApiError } from "@/server/errors";
import { getPublicListing } from "@/server/listings/service";
import { Carousel, type CarouselItem } from "./Carousel";
import { ExternalLinkButton } from "./ExternalLink";
import { Gallery, type DefectItem, type GalleryGroup } from "./Gallery";
import { IntentButton } from "./IntentButton";
import { INQUIRY_KEYS } from "./inquiry-keys";
import { IconBack } from "./icons";
import { LangMenu } from "./LangMenu";
import { FavoriteSlot } from "./MyPageFavorite";
import { priceLine, stayChip, subLabel } from "./format";
import type { PublicListing } from "./types";

/** value "" → row hidden · original → Korean official text shown in parentheses (zh-CN / en) */
type Row = [label: string, value: string, original?: string];

export function DetailHeader({ locale }: { locale: Locale }) {
  const tr = translator(locale);
  return (
    <header className="shh top">
      <Link className="ib" href={`/${locale}`} aria-label={tr("nav.back")}>
        <IconBack />
      </Link>
      <span className="shh-t">{tr("detail.title")}</span>
      <LangMenu locale={locale} />
    </header>
  );
}

/** 4:5 placeholder while the listing streams in (no text: the header above is already localized). */
export function DetailSkeleton() {
  return <div className="carousel" aria-busy="true" role="status" />;
}

function Kv({ rows }: { rows: Row[] }) {
  const r = rows.filter(([, v]) => v !== "");
  if (!r.length) return null;
  return (
    <dl className="kv">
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

/** Label for a legal/office/est field: ko → listing-fields ko, zh-CN/en → dictionary (zh copy reviewed in i18n files). */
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
      else if (f.type === "money") s = v === null || v === undefined ? "" : formatWon(v as number);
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
  const [p1, p2] = priceLine({ sec: l.sec, dealType: l.legal.dealType, deposit: l.legal.deposit, rent: l.legal.rent, sale: l.legal.sale }, tr);
  const by = (k: MediaCategory) => l.media.filter((m) => m.category === k);
  const firstPhoto = l.media.find((m) => m.kind === "photo" && m.category !== "defects")?.url ?? null;

  // top carousel: videos (main + extra); falls back to photos when there is no video
  const videos = [...by("main"), ...by("extra")];
  const cats = mediaCategoriesFor(l).filter((k) => !["main", "extra", "defects"].includes(k) && (l.sec === "rent" || !k.startsWith("map")));
  const carousel: CarouselItem[] = (videos.length ? videos : cats.flatMap(by)).map((m) => ({
    id: m.id, kind: m.kind as "photo" | "video", url: m.url, thumb: m.kind === "photo" ? m.thumbUrl : null, poster: m.thumbUrl ?? firstPhoto, alt: `${title} · ${mediaLabel(l, m.category as MediaCategory, locale)}`,
    caption: m.kind === "photo" ? mediaLabel(l, m.category as MediaCategory, locale) : undefined,
  }));
  const groups: GalleryGroup[] = videos.length
    ? cats
        .map((k) => ({ k, ms: by(k).filter((m) => m.kind === "photo") }))
        .filter((x) => x.ms.length)
        .map(({ k, ms }) => ({
          key: k, label: mediaLabel(l, k, locale), count: tr("detail.photoCount", { n: ms.length }),
          items: ms.map((m, i) => ({ id: m.id, url: m.url, thumb: m.thumbUrl, alt: `${mediaLabel(l, k, locale)} ${i + 1}` })),
        }))
    : [];
  const defects: DefectItem[] = by("defects").map((m) => {
    const level = (m.defectLevel ?? "minor") as DefectLevel;
    return { id: m.id, url: m.url, thumb: m.thumbUrl, level, levelLabel: tr(`detail.defectLevel.${level}`), note: m.note };
  });

  const T = l.terms;
  const hasTerms = !!(T.minMonths || T.maxPeople);
  const E = l.est as Record<string, string | number>;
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
        <Carousel items={carousel} slideLabel={tr("detail.slide", { n: "{n}", total: "{total}" })} />
        <section className="sec">
          <div className="cm-titlerow">
            <div className="price">
              {p1} {p2 && <small>{p2}</small>}
            </div>
            <FavoriteSlot type="listing" id={l.id} locale={locale} />
          </div>
          <h1 lang={l.text.lang} style={{ fontSize: 19, lineHeight: 1.3, margin: "4px 0 8px" }}>{title}</h1>
          <div className="fine">
            {subLabel(l, tr)} · {tr("detail.listingNo")} <span translate="no">{l.listingNo}</span>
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
          s={{ photos: tr("detail.photos"), enlarge: tr("detail.enlarge"), close: tr("detail.closeViewer"), viewer: tr("detail.viewer"), defects: tr("detail.defects"), asIs: tr("detail.defectAsIs") }}
        />

        {l.sec === "estate" && (estRows.some(([, v]) => v) || E.km || maps.length > 0) && (
          <section className="sec">
            <h2>{tr("detail.location")}</h2>
            {(E.km || E.min) && <p>{tr("detail.distance", { km: E.km ?? "-", min: E.min ?? "-" })}</p>}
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
              <p>{T.extraOk ? tr("detail.extraOk", { fee: T.extraFee ? formatWon(T.extraFee) : tr("price.negotiable") }) : tr("detail.extraNo")}</p>
            ) : null}
            {T.penalty ? <p>{tr("detail.penalty", { fee: formatWon(T.penalty) })}</p> : null}
          </section>
        )}

        <section className="sec">
          <h2>{tr("detail.legal")}</h2>
          <Kv rows={legalRows(l, locale)} />
          <h3>{tr("detail.office")}</h3>
          <Kv
            rows={OFFICE_FIELDS.map((f): Row =>
              f.key === "name" || f.key === "addr" || f.key === "brokerName"
                ? [fieldLabel(locale, f, `office.${f.key}`), ...textCell(l, `office.${f.key}`, l.office[f.key], tr)]
                : [fieldLabel(locale, f, `office.${f.key}`), l.office[f.key] ?? ""],
            )}
          />
          <p className="fine" style={{ marginTop: 8 }}>{tr("detail.legalFoot")}</p>
        </section>
      </main>
      <IntentButton
        s={{ cta: tr("detail.submitIntent"), hint: tr("detail.intentHint"), title: tr(l.sec === "rent" ? "inq.title.RENT" : "inq.title.ESTATE"), close: tr("inq.close") }}
        form={pick(locale, INQUIRY_KEYS)}
        kind={l.sec === "rent" ? "RENT" : "ESTATE"}
        listingId={l.id}
        locale={locale}
        backHref={l.sec === "rent" ? `/${locale}` : `/${locale}/estate`}
        terms={{
          minMonths: T.minMonths ?? null,
          maxPeople: T.maxPeople ?? null,
          extraOk: T.extraOk ?? null,
          extraFee: T.extraFee ? formatWon(T.extraFee) : tr("price.negotiable"),
          penalty: T.penalty ? formatWon(T.penalty) : null,
        }}
      />
    </>
  );
}

