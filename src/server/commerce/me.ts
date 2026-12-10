/**
 * Customer mypage (HANDOFF 2.5): own orders, own inquiries (re-submit uses the normal public submit), favorites.
 * CUSTOMER only, own rows only (userId from the session). Minimal fields: no staff memo, no attribution / interpreter /
 * office, no other customer data. Titles are the reviewed customer text in the requested language (→ zh-CN fallback;
 * the Korean original for ko) — never unreviewed machine text.
 */
import { z } from "zod";
import type { ContentType } from "@/lib/content-fields";
import { DEFAULT_LANG, LANGS, type ApiLang } from "@/lib/lang";
import { localizedName } from "@/lib/localized-name";
import { moneyToApi } from "@/lib/money";
import { ApiError, forbidden } from "../errors";
import type { Db } from "../db";
import { LISTING_PARTNER_ACTIVE, publicContentWhere } from "../partner-status";
import { pickPublicContentText } from "../content/i18n";
import { delegate, loadMany } from "../content/repo";
import { toPublicContentCard } from "../content/serialize";
import { CONTENT_TARGET_TYPE, TARGET_CONTENT_TYPE } from "../inquiries/targets";
import { listingInclude, pickPublicText, toPublicListingCard } from "../listings/serialize";
import type { Actor } from "../rbac/ownership";
import { can } from "../rbac/permissions";

const langQuery = z.object({ lang: z.enum(LANGS).catch(DEFAULT_LANG).default(DEFAULT_LANG) });
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

/** API favorite type ↔ stored target type */
export const FAVORITE_TYPES = { listing: "listing", shop: "shop_item", tour: "tour", travel: "travel_product", partner: "partner" } as const;
export type FavoriteType = keyof typeof FAVORITE_TYPES;
const STORED_TO_API = Object.fromEntries(Object.entries(FAVORITE_TYPES).map(([k, v]) => [v, k])) as Record<string, FavoriteType>;
/** technical guard against abuse (not a business rule) */
const MAX_FAVORITES = 500;

function assertCustomer(actor: Actor, action: "me:history" | "me:favorites") {
  if (actor.role !== "CUSTOMER" || !can(actor.role, action)) throw forbidden();
}

interface TitleRef {
  type: string | null;
  id: string | null;
}

/** customer titles for (targetType, id) refs; missing / non-public targets → { title: null, available: false } */
async function titlesFor(db: Db, refs: TitleRef[], lang: ApiLang) {
  const out = new Map<string, { title: string | null; available: boolean }>();
  const byType = new Map<string, Set<string>>();
  for (const r of refs) if (r.type && r.id) byType.set(r.type, (byType.get(r.type) ?? new Set()).add(r.id));
  for (const [t, set] of byType) {
    const ids = [...set];
    if (t === "listing") {
      const ls = await db.listing.findMany({ where: { id: { in: ids } }, select: { id: true, status: true, i18n: true, office: { select: { active: true } } } });
      for (const l of ls) {
        const text = l.status === "approved" && l.office.active ? pickPublicText(l.i18n, lang) : null;
        out.set(`${t}:${l.id}`, { title: text?.title ?? null, available: !!text });
      }
      continue;
    }
    const ct = TARGET_CONTENT_TYPE[t];
    if (!ct) continue;
    const visible = new Set((await delegate(db, ct).findMany({ where: publicContentWhere(ct, { id: { in: ids } }), select: { id: true } })).map((r) => r.id));
    const rows = await delegate(db, ct).findMany({ where: { id: { in: ids } }, select: { id: true, status: true } });
    const i18n = await db.contentI18n.findMany({ where: { ownerType: ct, ownerId: { in: ids } } });
    for (const r of rows) {
      const text = visible.has(r.id) ? pickPublicContentText(ct, i18n.filter((x) => x.ownerId === r.id), lang) : null;
      out.set(`${t}:${r.id}`, { title: text?.title ?? null, available: !!text });
    }
  }
  return (r: TitleRef) => (r.type && r.id ? (out.get(`${r.type}:${r.id}`) ?? { title: null, available: false }) : null);
}

/** GET /api/me/orders?lang= */
export async function myOrders(db: Db, actor: Actor, q: unknown) {
  assertCustomer(actor, "me:history");
  const { lang } = langQuery.parse(q ?? {});
  const rows = await db.order.findMany({ where: { userId: actor.id }, orderBy: { createdAt: "desc" }, take: 200 });
  const title = await titlesFor(db, rows.map((o) => ({ type: o.kind === "SHOP" ? "shop_item" : "travel_product", id: o.itemId })), lang);
  return {
    items: rows.map((o) => {
      const t = title({ type: o.kind === "SHOP" ? "shop_item" : "travel_product", id: o.itemId })!;
      return {
        orderNo: o.orderNo,
        kind: o.kind,
        category: o.category,
        item: { type: o.kind === "SHOP" ? "shop" : "travel", id: o.itemId, title: t.title, available: t.available },
        qty: o.qty,
        unitPrice: moneyToApi(o.unitPrice),
        amount: moneyToApi(o.amount),
        status: o.status,
        serviceDate: day(o.serviceDate),
        paidAt: iso(o.paidAt),
        fulfilledAt: iso(o.fulfilledAt),
        /** travel: the customer did not appear (status stays FULFILLED = completed; nothing refunded) */
        noShow: o.fulfilmentType === "NO_SHOW",
        cancelledAt: iso(o.cancelledAt),
        refundAmount: moneyToApi(o.refundAmount),
        createdAt: iso(o.createdAt),
      };
    }),
  };
}

/** GET /api/me/inquiries?lang= — own inquiries with the fields needed to re-submit (POST /api/public/inquiries) */
export async function myInquiries(db: Db, actor: Actor, q: unknown) {
  assertCustomer(actor, "me:history");
  const { lang } = langQuery.parse(q ?? {});
  const rows = await db.inquiry.findMany({
    where: { userId: actor.id },
    orderBy: { createdAt: "desc" },
    take: 200,
    select: { id: true, kind: true, targetType: true, targetId: true, status: true, checkIn: true, stayDays: true, stayMonths: true, people: true, note: true, details: true, lang: true, createdAt: true },
  });
  const title = await titlesFor(db, rows.map((r) => ({ type: r.targetType, id: r.targetId })), lang);
  return {
    items: rows.map((r) => {
      const t = title({ type: r.targetType, id: r.targetId });
      return {
        id: r.id,
        kind: r.kind,
        status: r.status,
        target: t ? { type: r.targetType, id: r.targetId, title: t.title, available: t.available } : null,
        checkIn: day(r.checkIn),
        stayDays: r.stayDays,
        stayMonths: r.stayMonths,
        people: r.people,
        note: r.note,
        details: r.kind === "SELL_REQUEST" || r.kind === "FIND_REQUEST" || r.kind === "TOUR" ? (r.details ?? null) : null,
        /** the customer can send it again (target still public, or no target) */
        canResubmit: !t || t.available,
        createdAt: iso(r.createdAt),
      };
    }),
  };
}

// ───────────────────────────── favorites ─────────────────────────────

export const favoriteBody = z.object({ type: z.enum(Object.keys(FAVORITE_TYPES) as [FavoriteType, ...FavoriteType[]]), id: z.string().trim().min(1).max(40) }).strict();

async function targetIsPublic(db: Db, storedType: string, id: string) {
  if (storedType === "listing") return (await db.listing.count({ where: { id, status: "approved", ...LISTING_PARTNER_ACTIVE } })) > 0;
  const ct = TARGET_CONTENT_TYPE[storedType];
  return !!ct && (await delegate(db, ct).count({ where: publicContentWhere(ct, { id }) })) > 0;
}

/** POST /api/me/favorites {type, id} — idempotent */
export async function addFavorite(db: Db, actor: Actor, body: unknown) {
  assertCustomer(actor, "me:favorites");
  const b = favoriteBody.parse(body);
  const targetType = FAVORITE_TYPES[b.type];
  if (!(await targetIsPublic(db, targetType, b.id))) throw new ApiError(404, "TARGET_NOT_FOUND", "찾을 수 없습니다.");
  if ((await db.favorite.count({ where: { userId: actor.id } })) >= MAX_FAVORITES && !(await db.favorite.findUnique({ where: { userId_targetType_targetId: { userId: actor.id, targetType, targetId: b.id } } })))
    throw new ApiError(409, "FAVORITES_LIMIT", "관심 목록이 가득 찼습니다.");
  const f = await db.favorite.upsert({ where: { userId_targetType_targetId: { userId: actor.id, targetType, targetId: b.id } }, create: { userId: actor.id, targetType, targetId: b.id }, update: {} });
  return { type: b.type, id: b.id, createdAt: f.createdAt.toISOString() };
}

/** DELETE /api/me/favorites {type, id} (or ?type&id) */
export async function removeFavorite(db: Db, actor: Actor, body: unknown) {
  assertCustomer(actor, "me:favorites");
  const b = favoriteBody.parse(body);
  const r = await db.favorite.deleteMany({ where: { userId: actor.id, targetType: FAVORITE_TYPES[b.type], targetId: b.id } });
  return { removed: r.count };
}

/** GET /api/me/favorites?lang&type — cards of public targets; targets no longer public → available false, item null */
export async function listFavorites(db: Db, actor: Actor, q: unknown) {
  assertCustomer(actor, "me:favorites");
  const b = z.object({ lang: z.enum(LANGS).catch(DEFAULT_LANG).default(DEFAULT_LANG), type: favoriteBody.shape.type.optional() }).parse(q ?? {});
  const favs = await db.favorite.findMany({ where: { userId: actor.id, ...(b.type ? { targetType: FAVORITE_TYPES[b.type] } : {}) }, orderBy: { createdAt: "desc" }, take: MAX_FAVORITES });
  const cards = new Map<string, unknown>();
  const ids = (t: string) => favs.filter((f) => f.targetType === t).map((f) => f.targetId);
  const listingIds = ids("listing");
  if (listingIds.length) {
    const ls = await db.listing.findMany({ where: { id: { in: listingIds }, status: "approved", ...LISTING_PARTNER_ACTIVE }, include: listingInclude });
    for (const l of ls) {
      const c = toPublicListingCard(l, b.lang);
      if (c) cards.set(`listing:${l.id}`, c);
    }
  }
  for (const [stored, ct] of Object.entries(TARGET_CONTENT_TYPE) as [string, ContentType][]) {
    const list = ids(stored);
    if (!list.length) continue;
    const rows = await delegate(db, ct).findMany({ where: publicContentWhere(ct, { id: { in: list } }) });
    const full = await loadMany(db, ct, rows);
    const agencyIds = [...new Set(rows.map((r) => r.agencyId).filter((x): x is string => !!x))];
    const agencies = agencyIds.length ? await db.agency.findMany({ where: { id: { in: agencyIds } }, select: { id: true, name: true, nameZh: true, linkUrl: true } }) : [];
    const ctx = { agencies: new Map(agencies.map((a) => [a.id, { name: localizedName(a, b.lang), linkUrl: a.linkUrl }])) };
    for (const c of full) {
      const card = toPublicContentCard(c, b.lang, ctx);
      if (card) cards.set(`${CONTENT_TARGET_TYPE[ct]}:${c.row.id}`, card);
    }
  }
  return {
    items: favs.map((f) => {
      const card = cards.get(`${f.targetType}:${f.targetId}`) ?? null;
      return { type: STORED_TO_API[f.targetType] ?? f.targetType, id: f.targetId, createdAt: f.createdAt.toISOString(), available: !!card, item: card };
    }),
  };
}
