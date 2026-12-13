import { safeExternalHref } from "@/lib/external-link";
import { pointOf, toLatLng } from "@/lib/geo";
import { coordsStatusOf } from "../geo/geocode";
import { missingLegal, type LegalValues } from "@/lib/legal";
import { fallbackOrder, fromDbLang, type ApiLang } from "@/lib/lang";
import { moneyToApi } from "@/lib/money";
import { estFieldsFor, LEGAL_FIELDS, SIBLING_UNIT_FLAG } from "@/lib/listing-fields";
import {
  cleanFields, cleanFieldSources, hasHangul, staleFieldTranslations, localizeValue, missingFieldTranslations, missingOfficeTranslations, OFFICE_TEXT_KEYS,
  SHOW_ORIGINAL_KEYS, translatableFields, type MissingTranslation, type OfficeText,
} from "@/lib/translatable";
import type { BrokerOffice, Listing, ListingI18n, Media, OfficeI18n, Property } from "../db";
import { propertyDisplay } from "@/lib/property-key";
import { customerTags } from "@/lib/customer-tags";
import { isRegisteredOffice } from "@/lib/office-badge";
import { isPublicMedia } from "../media/rules";
import { editableGroups } from "../rbac/fields";
import type { Role } from "../rbac/permissions";

export type OfficeWithI18n = BrokerOffice & { i18n: OfficeI18n[] };
export type ListingFull = Listing & {
  office: OfficeWithI18n;
  i18n: ListingI18n[];
  media: Media[];
  /** staff only (never in customer responses) */
  property?: Property | null;
  importedFrom?: { listingNo: string } | null;
};

export const listingInclude = {
  office: { include: { i18n: true } },
  i18n: true,
  media: { orderBy: [{ category: "asc" as const }, { sort: "asc" as const }] },
  property: true,
  importedFrom: { select: { listingNo: true } },
};

/** broker must (re)confirm legal particulars: imported (or ADMIN-edited during the import review) and not confirmed since */
export function legalUnconfirmed(l: Pick<Listing, "legalImportedAt" | "legalConfirmedAt">): boolean {
  return l.legalImportedAt !== null && l.legalConfirmedAt === null;
}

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
  return missingLegal({ ptype: l.ptype, sec: l.sec, legal: legalOf(l) as LegalValues, terms: { minMonths: l.minMonths } }, l.office ? officeOf(l.office) : null);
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
    noteKo: m.noteKo,
    /** 참고 이미지 (ADMIN-set): customers see a small "reference image" tag on it */
    isReference: m.isReference,
  };
}

/**
 * Defect note for the customer language: ko → noteKo (fallback noteZh), zh-CN → noteZh. A Korean note is never shown
 * to zh-CN customers. (Legacy noteEn values stay in the DB but are not shown anywhere.)
 */
export function defectNoteFor(m: Pick<Media, "noteZh" | "noteKo">, lang: ApiLang): string | null {
  if (lang === "ko") return m.noteKo ?? m.noteZh;
  return m.noteZh;
}

function publicMediaOf(m: Media, lang: ApiLang) {
  const { noteKo: _ko, ...rest } = mediaOf(m);
  void _ko;
  return { ...rest, /** defect note in the requested language (see defectNoteFor) */ note: m.category === "defects" ? defectNoteFor(m, lang) : null };
}

function i18nOf(r: ListingI18n) {
  return {
    lang: fromDbLang(r.lang),
    title: r.title,
    desc: r.desc,
    tags: r.tags,
    /** zh-CN: translations of free-text legal/est values ({} for ko) */
    fields: cleanFields(r.fields),
    /** zh-CN: Korean value each field translation was made from (per-field staleness; see translationMissing) */
    fieldSources: cleanFieldSources(r.fieldSources),
    source: r.source,
    reviewStatus: r.reviewStatus,
    reviewedBy: r.reviewedBy,
    reviewedAt: r.reviewedAt?.toISOString() ?? null,
    /** Korean source changed after this translation was reviewed/published (still public; needs re-check) */
    stale: r.sourceChangedAt !== null,
    sourceChangedAt: r.sourceChangedAt?.toISOString() ?? null,
    /** machine translation kept aside because this row is human-edited / reviewed / published (staff only) */
    machineSuggestion: (r.machineSuggestion as { title: string; desc: string; tags: string[]; fields: Record<string, string>; provider: string; createdAt: string } | null) ?? null,
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function officeTextOf(o: BrokerOffice): OfficeText {
  return { name: o.name, addr: o.addr, brokerName: o.brokerName };
}

export function officeI18nOf(r: OfficeI18n) {
  return {
    lang: fromDbLang(r.lang),
    name: r.name,
    addr: r.addr,
    brokerName: r.brokerName,
    source: r.source,
    reviewStatus: r.reviewStatus,
    reviewedBy: r.reviewedBy,
    reviewedAt: r.reviewedAt?.toISOString() ?? null,
    stale: r.sourceChangedAt !== null,
    sourceChangedAt: r.sourceChangedAt?.toISOString() ?? null,
    machineSuggestion: (r.machineSuggestion as { name: string; addr: string; brokerName: string; provider: string; createdAt: string } | null) ?? null,
    updatedAt: r.updatedAt.toISOString(),
  };
}

/** Published office translation for a language (null when none). */
export function publishedOfficeText(o: OfficeWithI18n, lang: ApiLang): OfficeText | null {
  const r = o.i18n.find((x) => fromDbLang(x.lang) === lang && x.reviewStatus === "published");
  return r ? { name: r.name, addr: r.addr, brokerName: r.brokerName } : null;
}

function textSourceOf(l: Listing) {
  return { sec: l.sec, ptype: l.ptype, legal: legalOf(l), est: (l.est as Record<string, unknown> | null) ?? {} };
}

/**
 * What a zh-CN row would still lack to be published: listing free-text values (key "addr", "est.nearby")
 * without a translation in `fields`, plus office fields ("office.name") without a published office translation.
 */
export function translationMissingFor(
  l: Listing & { office: OfficeWithI18n },
  lang: ApiLang,
  fields: Record<string, string>,
  fieldSources: Record<string, string> = {},
): MissingTranslation[] {
  if (lang === "ko") return [];
  const src = textSourceOf(l);
  return [
    ...missingFieldTranslations(src, fields),
    // per-field staleness: the Korean value changed since this field was translated (import from another listing, later edit)
    ...staleFieldTranslations(src, fields, fieldSources),
    ...missingOfficeTranslations(officeTextOf(l.office), publishedOfficeText(l.office, lang)),
  ];
}

function rowMissing(l: ListingFull, lang: ApiLang, r: ListingI18n | undefined) {
  return translationMissingFor(l, lang, cleanFields(r?.fields), cleanFieldSources(r?.fieldSources));
}

/** map point {lat, lng} — exact, staff and customers alike (owner decision 2026-12-12); null = none */
export function listingLocationOf(l: Pick<Listing, "lat" | "lng">) {
  const p = pointOf(l);
  return p ? toLatLng(p) : null;
}

/**
 * Addresses for the customer location block: the legal 소재지 as the broker wrote it (Korean) and its published zh-CN
 * translation (null when not published, when the Korean value changed since it was translated, or when the value has
 * no Hangul — then the Korean text is the address).
 */
export function listingAddresses(l: Pick<Listing, "addr"> & { i18n: Pick<ListingI18n, "lang" | "fields" | "fieldSources" | "reviewStatus">[] }) {
  const ko = l.addr?.trim() || null;
  if (!ko || !hasHangul(ko)) return { addressKo: ko, addressZh: null };
  const zh = l.i18n.find((r) => r.lang === "zh_CN" && r.reviewStatus === "published");
  const t = zh ? cleanFields(zh.fields).addr : undefined;
  const from = zh ? cleanFieldSources(zh.fieldSources).addr : undefined;
  const fresh = from === undefined || from.trim() === ko;
  return { addressKo: ko, addressZh: t && fresh ? t : null };
}

/** Staff (ADMIN/BROKER/INTERPRETER) view. */
export function toStaffListing(l: ListingFull, viewerRole: Role) {
  const i18n: Partial<Record<ApiLang, ReturnType<typeof i18nOf>>> = {};
  // legacy en rows are kept in the DB but not shown (English was removed)
  for (const r of l.i18n) if (r.lang !== "en") i18n[r.lang === "zh_CN" ? "zh-CN" : "ko"] = i18nOf(r);
  const officeI18n: Record<"zh-CN", ReturnType<typeof officeI18nOf> | null> = { "zh-CN": null };
  for (const r of l.office.i18n) if (r.lang === "zh_CN") officeI18n["zh-CN"] = officeI18nOf(r);
  return {
    id: l.id,
    /** 물건 번호 (R-00001 / E-00001), immutable */
    listingNo: l.listingNo,
    sec: l.sec,
    ptype: l.ptype,
    area: l.area,
    status: l.status,
    officeId: l.officeId,
    office: officeOf(l.office),
    legal: legalOf(l),
    terms: termsOf(l),
    est: (l.est as Record<string, string | number> | null) ?? {},
    /** optional external link (homepage / landing page); null = none */
    linkUrl: l.linkUrl ?? null,
    /** 지도 좌표 (exact, also public); null = none */
    location: listingLocationOf(l),
    /** "manual" (staff entered) | "geocoded" (found from 소재지) | "notFound" (automatic search failed) | "none" */
    coordsStatus: coordsStatusOf(l, l.addr),
    i18n,
    /** non-empty free-text legal/est values of this listing (Korean source) that translators translate into i18n[lang].fields */
    translatableFields: translatableFields(textSourceOf(l)),
    /** what blocks publishing each translation (same check as PUT …/i18n/:lang → 422 TRANSLATION_INCOMPLETE) */
    translationMissing: {
      "zh-CN": rowMissing(l, "zh-CN", l.i18n.find((r) => r.lang === "zh_CN")),
    },
    /** office name/addr/brokerName translations (edit via GET/PUT /api/offices/:id/i18n/:lang) */
    officeI18n,
    media: l.media.map((m) => ({ ...mediaOf(m), processStatus: m.processStatus, flag: m.flag, sizeBytes: m.sizeBytes, createdAt: m.createdAt.toISOString() })),
    missingLegal: missingFor(l),
    /** UI hint only; the server enforces field permissions independently */
    editableGroups: editableGroups(viewerRole).concat(
      viewerRole === "ADMIN" && l.importReview === "REQUIRED" ? (["legal", "terms", "est"] as const).filter((g) => !editableGroups(viewerRole).includes(g)) : [],
    ),
    /** 호실 (staff only) */
    property: l.property
      ? { id: l.property.id, propertyNo: l.property.propertyNo, display: propertyDisplay(l.property), sido: l.property.sido, sigungu: l.property.sigungu, addrBase: l.property.addrBase, buildingName: l.property.buildingName, dong: l.property.dong, ho: l.property.ho, buildingKey: l.property.buildingKey, masterListingId: l.property.masterListingId, isMaster: l.property.masterListingId === l.id }
      : null,
    /** 이전 자료 불러오기 provenance + platform review (null when never imported) */
    importInfo: l.importedAt
      ? {
          sourceListingId: l.importedFromId,
          sourceListingNo: l.importedFrom?.listingNo ?? null,
          scope: l.importScope as "unit" | "building" | null,
          importedAt: l.importedAt.toISOString(),
          importedBy: l.importedBy,
          review: { status: l.importReview, by: l.importReviewedBy, at: l.importReviewedAt?.toISOString() ?? null, note: l.importReviewNote },
          importedParts: (l.importedParts as Record<string, unknown> | null) ?? null,
          /** other-unit interior media waiting for ADMIN confirmation (hidden from customers) */
          siblingMediaPending: l.media.filter((m) => m.flag === SIBLING_UNIT_FLAG).length,
        }
      : null,
    /** NONE | REQUIRED | DONE — approve / unhide blocked while REQUIRED */
    importReview: l.importReview,
    /** submit (and approve) blocked with 409 LEGAL_NOT_CONFIRMED while required */
    legalConfirmation: { required: legalUnconfirmed(l), importedAt: l.legalImportedAt?.toISOString() ?? null, confirmedAt: l.legalConfirmedAt?.toISOString() ?? null },
    firstApprovedAt: l.firstApprovedAt?.toISOString() ?? null,
    createdBy: l.createdBy,
    updatedBy: l.updatedBy,
    submittedAt: l.submittedAt?.toISOString() ?? null,
    approvedBy: l.approvedBy,
    approvedAt: l.approvedAt?.toISOString() ?? null,
    rejectReason: l.rejectReason,
    hiddenAt: l.hiddenAt?.toISOString() ?? null,
    /** 계약 완료(비공개): when / by whom (user id) — null unless status = contracted */
    contractClosedAt: l.contractClosedAt?.toISOString() ?? null,
    contractClosedBy: l.contractClosedBy,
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
    listingNo: l.listingNo,
    sec: l.sec,
    ptype: l.ptype,
    area: l.area,
    status: l.status,
    officeId: l.officeId,
    officeName: l.office.name,
    /** false: the office is deactivated (거래 중단) → the listing is hidden from customers whatever its status */
    officeActive: l.office.active,
    titleKo: ko?.title ?? null,
    titleZh: zh?.title ?? null,
    zhReviewStatus: zh?.reviewStatus ?? null,
    /** Korean source changed after the zh-CN translation was reviewed/published */
    zhStale: zh ? zh.sourceChangedAt !== null : false,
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

/**
 * Customer text in fallback order: requested language → zh-CN.
 *  - zh-CN rows must be published (translator-reviewed). Legacy en rows are never used.
 *  - the ko row is the broker's original: usable whenever it has a title (no translation review needed).
 *    The caller guarantees the listing itself is approved.
 */
export function pickPublicText(rows: Pick<ListingI18n, "lang" | "title" | "desc" | "tags" | "reviewStatus">[], requested: ApiLang) {
  for (const lang of fallbackOrder(requested)) {
    const r = rows.find((x) => fromDbLang(x.lang) === lang);
    if (!r) continue;
    // internal / sample markers ("샘플", "样例", "sample", …) never reach customer chips (lib/customer-tags)
    if (r.reviewStatus === "published" || (lang === "ko" && r.title.trim())) return { lang, title: r.title, desc: r.desc, tags: customerTags(r.tags) };
  }
  return null;
}

/**
 * Free-text values for the customer language.
 *  - ko: raw (Korean) values.
 *  - zh-CN: translation from the published i18n row that supplied the text (and the published office translation
 *    of that language). Values without Hangul are shown raw. Missing translations → null, key listed in `untranslated`.
 *  - `originals`: Korean official text for legal.addr / office.name / office.addr / office.brokerName
 *    (UI shows "translation (original)"); only for zh-CN and only when the raw value contains Hangul.
 */
export function localizePublic(l: ListingFull, requested: ApiLang, textLang: ApiLang) {
  const korean = requested === "ko";
  const row = korean ? null : l.i18n.find((r) => fromDbLang(r.lang) === textLang && r.reviewStatus === "published");
  const fields = cleanFields(row?.fields);
  const officeT = korean ? null : publishedOfficeText(l.office, textLang);
  const untranslated: string[] = [];
  const originals: Record<string, string> = {};
  const loc = (key: string, raw: string | null, t: string | null | undefined) => {
    const r = localizeValue(raw, t, korean);
    if (r.missing) untranslated.push(key);
    if (!korean && raw && hasHangul(raw) && SHOW_ORIGINAL_KEYS.includes(key)) originals[key] = raw;
    return r.value;
  };

  const legal = legalOf(l);
  const building = l.ptype !== "land";
  // demo legalRows: a sale shows 매매가 only; other deals show 보증금 / 월세 only
  if (legal.dealType === "SALE") Object.assign(legal, { deposit: null, rent: null });
  else legal.sale = null;
  // ★ building-only numbers are never shown for land
  if (!building) Object.assign(legal, { mgmtFee: null, floorsTotal: null, approvalDate: null, direction: null, rooms: null, baths: null });
  for (const f of LEGAL_FIELDS) {
    if (f.type !== "t") continue;
    const k = f.key as "addr" | "mgmtItems" | "floor" | "moveIn" | "parking";
    if (!building && f.buildingOnly) {
      if (!korean && hasHangul(legal[k])) legal[k] = null; // not shown for land; never leak Korean
      continue;
    }
    legal[k] = loc(`legal.${k}`, legal[k], fields[k]);
  }

  const rawEst = (l.est as Record<string, string | number> | null) ?? {};
  const est: Record<string, string | number> = {};
  const defs = l.sec === "estate" ? estFieldsFor(l) : [];
  for (const [k, v] of Object.entries(rawEst)) {
    const d = defs.find((x) => x.key === k);
    if (!d) continue;
    if (d.type === "n" || typeof v === "number") {
      est[k] = v;
      continue;
    }
    const val = loc(`est.${k}`, v, fields[`est.${k}`]);
    if (val !== null) est[k] = val;
  }

  const raw = officeOf(l.office);
  const office: { name: string | null; addr: string | null; tel: string; regNo: string; brokerName: string | null } = { ...raw };
  for (const k of OFFICE_TEXT_KEYS) office[k] = loc(`office.${k}`, raw[k], officeT?.[k]);

  return { legal, est, office, originals, untranslated };
}

/** Customer-facing view: approved listings only, public text only, no internal/staff fields, no untranslated Korean. */
export function toPublicListing(l: ListingFull, requested: ApiLang) {
  const text = pickPublicText(l.i18n, requested);
  if (!text) return null;
  const media = l.media.filter(isPublicMedia).map((m) => publicMediaOf(m, requested));
  const loc = localizePublic(l, requested, text.lang);
  return {
    id: l.id,
    /** 물건 번호 — customers may quote it to staff */
    listingNo: l.listingNo,
    sec: l.sec,
    ptype: l.ptype,
    area: l.area,
    text,
    office: loc.office,
    /** 已登记中介 badge: the office is active and has a real registration number (the number itself is in office.regNo) */
    officeVerified: isRegisteredOffice(l.office),
    legal: loc.legal,
    terms: termsOf(l),
    est: loc.est,
    /** Korean official text keyed "legal.addr" | "office.name" | "office.addr" | "office.brokerName" (zh-CN only) */
    originals: loc.originals,
    /** keys ("legal.mgmtItems", "est.nearby", "office.name", …) whose translation is missing → value is null/absent */
    untranslated: loc.untranslated,
    /** optional external link (normalized http(s) href, opened in a new tab); null = none */
    linkUrl: safeExternalHref(l.linkUrl),
    /** map point {lat, lng} (exact; staff-entered or geocoded from 소재지); null = none */
    location: listingLocationOf(l),
    /** legal 소재지 (Korean original) + its published zh-CN translation, for map search / copy buttons */
    ...listingAddresses(l),
    media,
    approvedAt: l.approvedAt?.toISOString() ?? null,
  };
}

/** Feed card. */
export function toPublicListingCard(l: ListingFull, requested: ApiLang) {
  const full = toPublicListing(l, requested);
  if (!full) return null;
  const cover = full.media.find((m) => m.category === "main") ?? full.media.find((m) => m.category === "exterior") ?? full.media.find((m) => m.category === "mapWide") ?? full.media[0] ?? null;
  return {
    id: full.id,
    listingNo: full.listingNo,
    sec: full.sec,
    ptype: full.ptype,
    area: full.area,
    text: full.text,
    /** translated office name (null when the translation is missing; then show officeNameOriginal) */
    officeName: full.office.name,
    /** Korean official office name (zh-CN only, when it contains Hangul) */
    officeNameOriginal: full.originals["office.name"] ?? null,
    /** 已登记中介 badge (boolean only — the card never carries the registration number) */
    officeVerified: full.officeVerified,
    dealType: full.legal.dealType,
    deposit: full.legal.deposit,
    rent: full.legal.rent,
    sale: full.legal.sale,
    km: typeof full.est.km === "number" ? full.est.km : null,
    /** 최소 임대 기간 (months, rent terms) → first highlighted keyword chip in the feed */
    minMonths: full.terms.minMonths,
    /** key facts row (localized legal values; null = not shown) */
    facts: { rooms: full.legal.rooms, baths: full.legal.baths, areaM2: full.legal.areaM2, floor: full.legal.floor, parking: full.legal.parking },
    approvedAt: full.approvedAt,
    linkUrl: full.linkUrl,
    cover,
    /** poster image for a video cover: its thumbnail, else the first photo (feed shows this before the video loads) */
    posterUrl:
      cover?.kind === "video"
        ? (cover.thumbUrl ?? (full.media.find((m) => m.kind === "photo" && m.category !== "defects" && !m.category.startsWith("map")) ?? full.media.find((m) => m.kind === "photo"))?.url ?? null)
        : null,
    /** small still image for rails (今日推荐 / 相似房源): thumbnails first, never a video file */
    thumb: thumbOf(full.media, cover),
  };
}

type PublicMediaOut = NonNullable<ReturnType<typeof toPublicListing>>["media"][number];
function thumbOf(media: PublicMediaOut[], cover: PublicMediaOut | null): { url: string; isReference: boolean } | null {
  if (cover?.kind === "photo") return { url: cover.thumbUrl ?? cover.url, isReference: cover.isReference };
  if (cover?.kind === "video" && cover.thumbUrl) return { url: cover.thumbUrl, isReference: cover.isReference };
  const p = media.find((m) => m.kind === "photo" && m.category !== "defects" && !m.category.startsWith("map")) ?? media.find((m) => m.kind === "photo");
  return p ? { url: p.thumbUrl ?? p.url, isReference: p.isReference } : null;
}
