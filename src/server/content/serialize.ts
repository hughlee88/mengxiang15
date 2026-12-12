/**
 * Content views. Staff view (ADMIN / owner / INTERPRETER) and customer views (published content only, published text
 * only, no internal fields: no seller / creator / approver ids, no status history, no unreviewed machine text).
 */
import type { ContentType } from "@/lib/content-fields";
import { fromDbLang, isApiLang, type ApiLang } from "@/lib/lang";
import { moneyToApi } from "@/lib/money";
import { safeExternalHref } from "@/lib/external-link";
import { pointOf, toLatLng } from "@/lib/geo";
import { coordsStatusOf } from "../geo/geocode";
import type { ContentI18n, Media } from "../db";
import { isPublicMedia } from "../media/rules";
import { can, type Role } from "../rbac/permissions";
import { itemMarginEstimate, purchaseFlag } from "../commerce/purchase";
import { cleanExtra, contentTranslationMissing, pickPublicContentText } from "./i18n";
import type { ContentFull, ContentRow } from "./repo";
import { missingForApproval } from "./status";

const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;

export function contentMediaUrl(m: Pick<Media, "id">) {
  return `/api/media/${m.id}`;
}

function mediaView(m: Media) {
  return {
    id: m.id,
    category: m.category,
    kind: m.kind,
    url: contentMediaUrl(m),
    thumbUrl: m.thumbKey ? `${contentMediaUrl(m)}?v=thumb` : null,
    mime: m.mime,
    durationSec: m.durationSec,
    width: m.width,
    height: m.height,
    sort: m.sort,
  };
}


function i18nView(type: ContentType, r: ContentI18n) {
  return {
    lang: fromDbLang(r.lang),
    title: r.title,
    desc: r.desc,
    tags: r.tags,
    extra: cleanExtra(type, r.extra),
    source: r.source,
    reviewStatus: r.reviewStatus,
    reviewedBy: r.reviewedBy,
    reviewedAt: iso(r.reviewedAt),
    stale: r.sourceChangedAt !== null,
    sourceChangedAt: iso(r.sourceChangedAt),
    machineSuggestion: (r.machineSuggestion as { title: string; desc: string; tags: string[]; extra: Record<string, string>; provider: string; createdAt: string } | null) ?? null,
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function koOf(c: ContentFull) {
  const ko = c.i18n.find((r) => r.lang === "ko");
  return ko ? { title: ko.title, desc: ko.desc, tags: ko.tags, extra: cleanExtra(c.type, ko.extra) } : null;
}

export function approvalMissing(c: ContentFull) {
  const ko = koOf(c);
  return missingForApproval({
    type: c.type,
    ko: ko ? { title: ko.title, extra: ko.extra } : null,
    photoCount: c.media.filter((m) => m.kind === "photo" && m.category === "photo").length,
    mediaCount: c.media.length,
    price: c.row.price ?? null,
    cat: c.row.cat ?? null,
    cond: c.row.cond ?? null,
    authCertified: c.row.authCertified ?? false,
    agencyId: c.row.agencyId ?? null,
  });
}

/** type-specific business fields (same for staff; public picks a subset) */
function fieldsOf(type: ContentType, r: ContentRow) {
  return { ...typeFieldsOf(type, r), linkUrl: r.linkUrl ?? null };
}

function typeFieldsOf(type: ContentType, r: ContentRow) {
  switch (type) {
    case "SHOP_ITEM":
      return { cat: r.cat, cond: r.cond, price: moneyToApi(r.price ?? null), stock: r.stock, soldOut: (r.stock ?? 0) <= 0, official: r.official, authCertified: r.authCertified, sellerType: r.sellerType, sellerId: r.sellerId ?? null };
    case "TOUR":
      return { agencyId: r.agencyId ?? null, area: r.area, mapUrl: r.mapUrl, location: locationOf(r), staffName: r.staffName, wechatId: r.wechatId };
    case "TRAVEL_PRODUCT":
      return { agencyId: r.agencyId ?? null, tourId: r.tourId ?? null, price: moneyToApi(r.price ?? null), unit: r.unit, capacity: r.capacity ?? null, minPeople: r.minPeople ?? null, days: r.days ?? null };
    case "PARTNER":
      return { name: r.name, area: r.area, category: r.category, phone: r.phone, wechatId: r.wechatId, couponCode: r.couponCode, mapUrl: r.mapUrl, location: locationOf(r) };
  }
}

/** tour / partner map point {lat, lng} (exact — business locations are public); null = not entered */
export function locationOf(r: Pick<ContentRow, "lat" | "lng">) {
  const p = pointOf(r);
  return p ? toLatLng(p) : null;
}

/** Korean address (ko original `address` extra): Korean map app search, "copy Korean address" (taxi), geocoding */
export function koreanAddressOf(c: ContentFull): string | null {
  const ko = c.i18n.find((x) => x.lang === "ko");
  const v = ko ? cleanExtra(c.type, ko.extra).address : undefined;
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/**
 * Published Chinese address (zh-CN `address` extra) for "copy Chinese address" (高德 / 百度 search). null when the zh-CN
 * text is not published, when the Korean original changed since it was reviewed (stale — it may be an old address), or
 * when it is the same text as the Korean one.
 */
export function chineseAddressOf(c: ContentFull): string | null {
  const zh = c.i18n.find((x) => x.lang === "zh_CN");
  if (!zh || zh.reviewStatus !== "published" || zh.sourceChangedAt !== null) return null;
  const v = cleanExtra(c.type, zh.extra).address?.trim();
  return v && v !== koreanAddressOf(c) ? v : null;
}

/**
 * 플랫폼 매입 상품 block (owner decision 2026-12-09) — ONLY for roles with supplier:manage (ADMIN). Cost prices are
 * never part of any other staff view (seller, agency, interpreter …) nor of the customer views below.
 */
export function purchaseView(type: ContentType, r: ContentRow, viewerRole: Role) {
  if (type !== "SHOP_ITEM" || !can(viewerRole, "supplier:manage")) return {};
  const p = { source: (r.purchaseSource ?? null) as "SUPPLIER" | "OWN_STOCK" | null, shopSupplierId: r.shopSupplierId ?? null, unitCost: r.unitCost ?? null };
  const est = r.sellerType === "PLATFORM" ? itemMarginEstimate(r.price ?? null, p.unitCost) : null;
  return {
    purchase: {
      source: p.source,
      shopSupplierId: p.shopSupplierId,
      unitCost: moneyToApi(p.unitCost),
      /** SOURCE_MISSING / COST_MISSING (PLATFORM items) or null */
      flag: purchaseFlag(r.sellerType ?? "", p),
      /** sale − cost at the current price (other parties' shares not included) */
      marginEstimate: est ? { amount: moneyToApi(est.amount), bp: est.bp } : null,
    },
  };
}

/** Staff view (ADMIN / owner / INTERPRETER). */
export function toStaffContent(c: ContentFull, viewerRole: Role) {
  const ko = c.i18n.find((r) => r.lang === "ko") ?? null;
  const i18n: Partial<Record<ApiLang, ReturnType<typeof i18nView>>> = {};
  // legacy en rows are kept in the DB but not shown (English was removed)
  for (const r of c.i18n) {
    const l = fromDbLang(r.lang);
    if (isApiLang(l)) i18n[l] = i18nView(c.type, r);
  }
  const tm = (lang: "zh_CN") => {
    const r = c.i18n.find((x) => x.lang === lang);
    return contentTranslationMissing(c.type, ko ? { title: ko.title, desc: ko.desc, extra: ko.extra } : null, r ?? { title: "", desc: "", extra: {} });
  };
  const r = c.row;
  return {
    type: c.type,
    id: r.id,
    status: r.status,
    ...fieldsOf(c.type, r),
    ...purchaseView(c.type, r, viewerRole),
    /** TOUR / PARTNER 지도 좌표: "manual" (staff entered) | "geocoded" (found from the Korean address) | "notFound" | "none" */
    ...(c.type === "TOUR" || c.type === "PARTNER" ? { coordsStatus: coordsStatusOf(geoRowOf(r), koreanAddressOf(c)) } : {}),
    sort: r.sort,
    i18n,
    /** what blocks publishing each translation (PUT …/i18n/:lang reviewStatus=published → 422 TRANSLATION_INCOMPLETE) */
    translationMissing: { "zh-CN": tm("zh_CN") },
    /** what blocks approval (transition approve → 422 CONTENT_INCOMPLETE) */
    missing: approvalMissing(c),
    media: c.media.map((m) => ({ ...mediaView(m), processStatus: m.processStatus, flag: m.flag, sizeBytes: m.sizeBytes, createdAt: m.createdAt.toISOString() })),
    /** UI hints only — the server enforces permissions independently */
    canApprove: can(viewerRole, "content:approve"),
    canEditTranslations: can(viewerRole, "content:i18n:translate"),
    feeSplitUrl: c.type === "TOUR" ? null : `/api/products/${c.type}/${r.id}/fee-split`,
    createdBy: r.createdBy,
    updatedBy: r.updatedBy,
    submittedAt: iso(r.submittedAt),
    approvedBy: r.approvedBy,
    approvedAt: iso(r.approvedAt),
    rejectReason: r.rejectReason,
    hiddenAt: iso(r.hiddenAt),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

/** Compact staff list row (purchase block for ADMIN only) */
export function toStaffContentRow(c: ContentFull, viewerRole?: Role) {
  const ko = c.i18n.find((r) => r.lang === "ko");
  const zh = c.i18n.find((r) => r.lang === "zh_CN");
  const cover = c.media.find((m) => m.category === "photo") ?? c.media[0];
  return {
    type: c.type,
    id: c.row.id,
    status: c.row.status,
    ...fieldsOf(c.type, c.row),
    ...(viewerRole ? purchaseView(c.type, c.row, viewerRole) : {}),
    titleKo: ko?.title ?? null,
    titleZh: zh?.title ?? null,
    zhReviewStatus: zh?.reviewStatus ?? null,
    zhStale: zh ? zh.sourceChangedAt !== null : false,
    cover: cover ? mediaView(cover) : null,
    mediaCount: c.media.length,
    missingCount: approvalMissing(c).length,
    rejectReason: c.row.rejectReason,
    submittedAt: iso(c.row.submittedAt),
    updatedAt: c.row.updatedAt.toISOString(),
  };
}

const geoRowOf = (r: ContentRow) => ({ lat: r.lat ?? null, lng: r.lng ?? null, coordsSource: r.coordsSource ?? null, geocodeTriedAt: r.geocodeTriedAt ?? null, geocodeAddrHash: r.geocodeAddrHash ?? null });

// ───────────────────────────── public (customer) ─────────────────────────────

export interface PublicCtx {
  agencies?: Map<string, { name: string; linkUrl: string | null }>;
}

function publicMedia(c: ContentFull) {
  return c.media.filter(isPublicMedia).map(mediaView);
}

/**
 * Customer view. Returns null when no customer text exists for the language chain (then the item is not listed).
 * Never includes: sellerId / createdBy / approvedBy / reject reason / status / sort / staff-only fields.
 */
export function toPublicContent(c: ContentFull, lang: ApiLang, ctx: PublicCtx = {}) {
  const text = pickPublicContentText(c.type, c.i18n, lang);
  if (!text) return null;
  const r = c.row;
  const base = {
    type: c.type, id: r.id, text: { lang: text.lang, title: text.title, desc: text.desc, tags: text.tags }, extra: text.extra, untranslated: text.untranslated, media: publicMedia(c), approvedAt: iso(r.approvedAt),
    /** optional external link of the business (normalized http(s) href, opened in a new tab); null = none */
    linkUrl: safeExternalHref(r.linkUrl),
  };
  const a = r.agencyId ? (ctx.agencies?.get(r.agencyId) ?? null) : null;
  const agency = a ? { name: a.name, linkUrl: safeExternalHref(a.linkUrl) } : null;
  switch (c.type) {
    case "SHOP_ITEM":
      return {
        ...base,
        cat: r.cat, cond: r.cond, price: moneyToApi(r.price ?? null), soldOut: (r.stock ?? 0) <= 0,
        /** PLATFORM = 平台商品; USER = 用户出售 (seller identity is never public) */
        seller: r.sellerType === "PLATFORM" ? "PLATFORM" : "USER",
        official: !!r.official,
        authCertified: !!r.authCertified,
      };
    case "TOUR":
      return { ...base, area: r.area || null, mapUrl: r.mapUrl || null, location: locationOf(r), addressKo: koreanAddressOf(c), addressZh: chineseAddressOf(c), agency, contact: r.staffName || r.wechatId ? { staffName: r.staffName || null, wechatId: r.wechatId || null } : null };
    case "TRAVEL_PRODUCT":
      return { ...base, tourId: r.tourId ?? null, price: moneyToApi(r.price ?? null), unit: r.unit, capacity: r.capacity ?? null, minPeople: r.minPeople ?? null, days: r.days ?? null, agency };
    case "PARTNER":
      return { ...base, area: r.area || null, category: r.category, phone: r.phone || null, wechatId: r.wechatId || null, couponCode: r.couponCode || null, mapUrl: r.mapUrl || null, location: locationOf(r), addressKo: koreanAddressOf(c), addressZh: chineseAddressOf(c) };
  }
}

/** Feed card (list) */
export function toPublicContentCard(c: ContentFull, lang: ApiLang, ctx: PublicCtx = {}) {
  const full = toPublicContent(c, lang, ctx);
  if (!full) return null;
  const cover = full.media.find((m) => m.category === "video") ?? full.media.find((m) => m.category === "photo") ?? full.media[0] ?? null;
  const poster = cover?.kind === "video" ? (cover.thumbUrl ?? full.media.find((m) => m.kind === "photo")?.url ?? null) : null;
  const { media: _m, ...rest } = full;
  void _m;
  return { ...rest, text: { ...rest.text, desc: rest.text.desc.slice(0, 120) }, cover, posterUrl: poster, hasVideo: full.media.some((m) => m.kind === "video") };
}
