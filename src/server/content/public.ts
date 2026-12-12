/**
 * Customer (public) content APIs: approved content only, with customer text in the requested language chain
 * (requested → zh-CN; ko original for ko). Never returns unreviewed machine text or seller / staff fields.
 * Content of a deactivated partner (거래 중단: agency → tours / travel products, supplier → shop items) is hidden
 * (src/server/partner-status.ts) — lists skip it, details are 404.
 */
import { z } from "zod";
import { localizedName } from "@/lib/localized-name";
import { SHOP_CATEGORY_KEYS, noCondFilter, type ContentType, type ShopCategory } from "@/lib/content-fields";
import { DEFAULT_LANG, LANGS, fallbackOrder, toDbLang, type ApiLang } from "@/lib/lang";
import { notFound } from "../errors";
import { getDb, type Db, type Prisma } from "../db";
import { delegate, loadContent, loadMany, type ContentFull } from "./repo";
import { toPublicContent, toPublicContentCard, type PublicCtx } from "./serialize";
import { contentPartnerActive, publicContentWhere } from "../partner-status";

const base = {
  lang: z.enum(LANGS).catch(DEFAULT_LANG).default(DEFAULT_LANG),
  take: z.coerce.number().int().min(1).max(50).optional(),
  cursor: z.string().max(40).optional(),
};
export const PUBLIC_QUERIES = {
  SHOP_ITEM: z.object({ ...base, cat: z.enum(SHOP_CATEGORY_KEYS as [ShopCategory, ...ShopCategory[]]).optional(), cond: z.enum(["NEW", "USED"]).optional() }),
  TOUR: z.object({ ...base, area: z.string().max(20).optional() }),
  TRAVEL_PRODUCT: z.object({ ...base, tourId: z.string().max(40).optional() }),
  PARTNER: z.object({ ...base, area: z.string().max(20).optional(), category: z.string().max(20).optional() }),
} as const;

/** ids of content of a type that has customer text for the language chain (mirrors pickPublicContentText) */
async function idsWithText(db: Db, type: ContentType, lang: ApiLang): Promise<string[]> {
  const ok: Prisma.ContentI18nWhereInput[] = [{ reviewStatus: "published", lang: { in: fallbackOrder(lang).map(toDbLang) }, title: { not: "" } }];
  if (lang === "ko") ok.push({ lang: "ko", title: { not: "" } });
  const rows = await db.contentI18n.findMany({ where: { ownerType: type, OR: ok }, select: { ownerId: true } });
  return [...new Set(rows.map((r) => r.ownerId))];
}

/** agency names in the customer language (zh-CN → nameZh, fallback Korean name; ko → Korean name) + optional link */
async function ctxFor(db: Db, items: ContentFull[], lang: ApiLang): Promise<PublicCtx> {
  const ids = [...new Set(items.map((c) => c.row.agencyId).filter((x): x is string => !!x))];
  if (!ids.length) return {};
  const agencies = await db.agency.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, nameZh: true, linkUrl: true } });
  return { agencies: new Map(agencies.map((a) => [a.id, { name: localizedName(a, lang), linkUrl: a.linkUrl }])) };
}

/** GET /api/public/{shop|tours|travel-products|partners} */
export async function listPublicContent(type: ContentType, sp: URLSearchParams, db: Db = getDb()) {
  const q = PUBLIC_QUERIES[type].parse(Object.fromEntries(sp)) as { lang: ApiLang; take?: number; cursor?: string } & Record<string, string | undefined>;
  const take = q.take ?? 20;
  const where: Record<string, unknown> = { id: { in: await idsWithText(db, type, q.lang) } };
  if (type === "SHOP_ITEM") {
    if (q.cat) where.cat = q.cat;
    // demo renderShop: SPECIAL OFFER has no new/used filter; 화장품·건강보조식품 is new-only (no filter either)
    if (q.cond && !noCondFilter(q.cat)) where.cond = q.cond;
  }
  if ((type === "TOUR" || type === "PARTNER") && q.area) where.area = q.area;
  if (type === "PARTNER" && q.category) where.category = q.category;
  if (type === "TRAVEL_PRODUCT" && q.tourId) where.tourId = q.tourId;
  const rows = await delegate(db, type).findMany({
    where: publicContentWhere(type, where),
    orderBy: [{ sort: "asc" }, { approvedAt: "desc" }, { id: "desc" }],
    take: take + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
  });
  const page = rows.slice(0, take);
  const full = await loadMany(db, type, page);
  const ctx = await ctxFor(db, full, q.lang);
  return { items: full.map((c) => toPublicContentCard(c, q.lang, ctx)).filter(Boolean), nextCursor: rows.length > take ? page[page.length - 1]!.id : null };
}

/** GET /api/public/{…}/:id — 404 unless approved and text exists. Tours include their published travel products. */
export async function getPublicContent(type: ContentType, id: string, langRaw: string | null, db: Db = getDb()) {
  const lang = z.enum(LANGS).catch(DEFAULT_LANG).parse(langRaw ?? DEFAULT_LANG);
  const c = await loadContent(db, type, id);
  if (!c || c.row.status !== "approved" || !(await contentPartnerActive(db, type, c.row))) throw notFound();
  const extraRows: ContentFull[] = [];
  let products: ContentFull[] = [];
  if (type === "TOUR") {
    const rows = await db.travelProduct.findMany({ where: publicContentWhere("TRAVEL_PRODUCT", { tourId: id }), orderBy: [{ sort: "asc" }, { approvedAt: "desc" }] });
    products = await loadMany(db, "TRAVEL_PRODUCT", rows as never);
    extraRows.push(...products);
  }
  const ctx = await ctxFor(db, [c, ...extraRows], lang);
  const out = toPublicContent(c, lang, ctx);
  if (!out) throw notFound();
  if (type === "TRAVEL_PRODUCT") {
    // only expose the link (and the tour's map point / Korean address) when the tour itself is public
    const t = c.row.tourId ? await db.tour.count({ where: { AND: [{ id: c.row.tourId }, publicContentWhere("TOUR")] } }) : 0;
    const tour = t ? await loadContent(db, "TOUR", c.row.tourId!) : null;
    const pub = tour
      ? (toPublicContent(tour, lang) as { text: { title: string; lang: string }; location: { lat: number; lng: number } | null; addressKo: string | null; addressZh: string | null } | null)
      : null;
    const place = pub ? { title: pub.text.title, lang: pub.text.lang, location: pub.location, addressKo: pub.addressKo, addressZh: pub.addressZh } : null;
    Object.assign(out, { tourId: t ? c.row.tourId : null, tourPlace: place && (place.location || place.addressKo) ? place : null });
  }
  if (type === "TOUR") return { ...out, products: products.map((p) => toPublicContentCard(p, lang, ctx)).filter(Boolean) };
  return out;
}
