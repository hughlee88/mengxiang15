import { missingLegal, type LegalValues } from "@/lib/legal";
import { fromDbLang, type ApiLang } from "@/lib/lang";
import { moneyToApi } from "@/lib/money";
import type { BrokerOffice, Listing, ListingI18n, Media } from "../db";
import { editableGroups } from "../rbac/fields";
import type { Role } from "../rbac/permissions";

export type ListingFull = Listing & { office: BrokerOffice; i18n: ListingI18n[]; media: Media[] };

export const listingInclude = {
  office: true,
  i18n: true,
  media: { orderBy: [{ category: "asc" as const }, { sort: "asc" as const }] },
};

function dateOnly(d: Date | null): string | null {
  return d ? d.toISOString().slice(0, 10) : null;
}

/** legal values as plain API values (money → number, Decimal → number, date → YYYY-MM-DD) */
export function legalOf(l: Listing) {
  return {
    addr: l.addr,
    areaM2: l.areaM2 === null ? null : Number(l.areaM2.toString()),
    objType: l.objType,
    dealType: l.dealType,
    deposit: moneyToApi(l.deposit),
    rent: moneyToApi(l.rent),
    sale: moneyToApi(l.sale),
    mgmtFee: moneyToApi(l.mgmtFee),
    mgmtItems: l.mgmtItems,
    floorsTotal: l.floorsTotal,
    floor: l.floor,
    approvalDate: dateOnly(l.approvalDate),
    direction: l.direction,
    rooms: l.rooms,
    baths: l.baths,
    moveIn: l.moveIn,
    parking: l.parking,
  };
}

export function termsOf(l: Listing) {
  return { minMonths: l.minMonths, maxPeople: l.maxPeople, extraOk: l.extraOk, extraFee: moneyToApi(l.extraFee), penalty: moneyToApi(l.penalty) };
}

export function officeOf(o: BrokerOffice) {
  return { name: o.name, addr: o.addr, tel: o.tel, regNo: o.regNo, brokerName: o.brokerName };
}

export function missingFor(l: Listing & { office: BrokerOffice | null }) {
  return missingLegal({ ptype: l.ptype, legal: legalOf(l) as LegalValues }, l.office ? officeOf(l.office) : null);
}

export function mediaUrl(m: Pick<Media, "id">) {
  return `/api/media/${m.id}`;
}

function mediaOf(m: Media) {
  return {
    id: m.id,
    category: m.category,
    kind: m.kind,
    url: mediaUrl(m),
    thumbUrl: m.thumbKey ? `${mediaUrl(m)}?v=thumb` : null,
    mime: m.mime,
    durationSec: m.durationSec,
    width: m.width,
    height: m.height,
    sort: m.sort,
    defectLevel: m.defectLevel,
    noteZh: m.noteZh,
  };
}

function i18nOf(r: ListingI18n) {
  return {
    lang: fromDbLang(r.lang),
    title: r.title,
    desc: r.desc,
    tags: r.tags,
    source: r.source,
    reviewStatus: r.reviewStatus,
    reviewedBy: r.reviewedBy,
    reviewedAt: r.reviewedAt?.toISOString() ?? null,
    updatedAt: r.updatedAt.toISOString(),
  };
}

/** Staff (ADMIN/BROKER/INTERPRETER) view. */
export function toStaffListing(l: ListingFull, viewerRole: Role) {
  const i18n: Partial<Record<ApiLang, ReturnType<typeof i18nOf>>> = {};
  for (const r of l.i18n) i18n[fromDbLang(r.lang)] = i18nOf(r);
  return {
    id: l.id,
    sec: l.sec,
    ptype: l.ptype,
    area: l.area,
    status: l.status,
    officeId: l.officeId,
    office: officeOf(l.office),
    legal: legalOf(l),
    terms: termsOf(l),
    est: (l.est as Record<string, string | number> | null) ?? {},
    i18n,
    media: l.media.map((m) => ({ ...mediaOf(m), processStatus: m.processStatus, flag: m.flag, sizeBytes: m.sizeBytes, createdAt: m.createdAt.toISOString() })),
    missingLegal: missingFor(l),
    /** UI hint only; the server enforces field permissions independently */
    editableGroups: editableGroups(viewerRole),
    createdBy: l.createdBy,
    updatedBy: l.updatedBy,
    submittedAt: l.submittedAt?.toISOString() ?? null,
    approvedBy: l.approvedBy,
    approvedAt: l.approvedAt?.toISOString() ?? null,
    rejectReason: l.rejectReason,
    hiddenAt: l.hiddenAt?.toISOString() ?? null,
    createdAt: l.createdAt.toISOString(),
    updatedAt: l.updatedAt.toISOString(),
  };
}

/** Compact staff list row. */
export function toStaffListingRow(l: ListingFull) {
  const ko = l.i18n.find((r) => r.lang === "ko");
  const zh = l.i18n.find((r) => r.lang === "zh_CN");
  const cover = l.media.find((m) => m.category === "main") ?? l.media.find((m) => m.kind === "photo");
  return {
    id: l.id,
    sec: l.sec,
    ptype: l.ptype,
    area: l.area,
    status: l.status,
    officeId: l.officeId,
    officeName: l.office.name,
    titleKo: ko?.title ?? null,
    titleZh: zh?.title ?? null,
    zhReviewStatus: zh?.reviewStatus ?? null,
    dealType: l.dealType,
    deposit: moneyToApi(l.deposit),
    rent: moneyToApi(l.rent),
    sale: moneyToApi(l.sale),
    cover: cover ? mediaOf(cover) : null,
    mediaCount: l.media.length,
    missingLegalCount: missingFor(l).length,
    rejectReason: l.rejectReason,
    submittedAt: l.submittedAt?.toISOString() ?? null,
    updatedAt: l.updatedAt.toISOString(),
  };
}

/** Pick the published text in fallback order (requested → zh-CN). */
export function pickPublishedText(rows: ListingI18n[], order: ApiLang[]) {
  for (const lang of order) {
    const r = rows.find((x) => fromDbLang(x.lang) === lang && x.reviewStatus === "published");
    if (r) return { lang, title: r.title, desc: r.desc, tags: r.tags };
  }
  return null;
}

/** Customer-facing view: approved listings only, published text only, no internal/staff fields. */
export function toPublicListing(l: ListingFull, order: ApiLang[]) {
  const text = pickPublishedText(l.i18n, order);
  if (!text) return null;
  const media = l.media.filter((m) => !m.flag && m.processStatus !== "failed").map(mediaOf);
  return {
    id: l.id,
    sec: l.sec,
    ptype: l.ptype,
    area: l.area,
    text,
    office: officeOf(l.office),
    legal: legalOf(l),
    terms: termsOf(l),
    est: (l.est as Record<string, string | number> | null) ?? {},
    media,
    approvedAt: l.approvedAt?.toISOString() ?? null,
  };
}

/** Feed card. */
export function toPublicListingCard(l: ListingFull, order: ApiLang[]) {
  const full = toPublicListing(l, order);
  if (!full) return null;
  const cover = full.media.find((m) => m.category === "main") ?? full.media.find((m) => m.category === "exterior") ?? full.media.find((m) => m.category === "mapWide") ?? full.media[0] ?? null;
  return {
    id: full.id,
    sec: full.sec,
    ptype: full.ptype,
    area: full.area,
    text: full.text,
    officeName: full.office.name,
    dealType: full.legal.dealType,
    deposit: full.legal.deposit,
    rent: full.legal.rent,
    sale: full.legal.sale,
    km: typeof full.est.km === "number" ? full.est.km : null,
    cover,
    /** poster image for a video cover: its thumbnail, else the first photo (feed shows this before the video loads) */
    posterUrl:
      cover?.kind === "video"
        ? (cover.thumbUrl ?? (full.media.find((m) => m.kind === "photo" && m.category !== "defects" && !m.category.startsWith("map")) ?? full.media.find((m) => m.kind === "photo"))?.url ?? null)
        : null,
  };
}
