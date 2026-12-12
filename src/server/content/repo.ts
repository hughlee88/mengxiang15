/**
 * Uniform access to the four content tables (shop_items, tours, travel_products, partners) + their content_i18n rows
 * and media. Rows are returned as `ContentRow` (all columns of the table; type-specific ones optional).
 */
import type { ContentType } from "@/lib/content-fields";
import type { Db, Media, Prisma, Tx, ContentI18n } from "../db";
import type { ContentOwnerRef } from "./access";

type DbLike = Db | Tx;

export interface ContentRow {
  id: string;
  status: string;
  sort: number;
  createdBy: string | null;
  updatedBy: string | null;
  submittedAt: Date | null;
  approvedBy: string | null;
  approvedAt: Date | null;
  rejectReason: string | null;
  hiddenAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  // shop
  cat?: string;
  cond?: string;
  price?: bigint;
  sellerType?: string;
  sellerId?: string | null;
  official?: boolean;
  authCertified?: boolean;
  stock?: number;
  /** ADMIN only (never serialized for other roles) */
  purchaseSource?: string | null;
  shopSupplierId?: string | null;
  unitCost?: bigint | null;
  // tour / travel / partner
  agencyId?: string | null;
  tourId?: string | null;
  area?: string;
  mapUrl?: string;
  /** tour / partner map point (Prisma Decimal) */
  lat?: { toString(): string } | null;
  lng?: { toString(): string } | null;
  /** "manual" | "geocoded" | null and the last automatic attempt (src/server/geo) */
  coordsSource?: string | null;
  geocodeTriedAt?: Date | null;
  geocodeAddrHash?: string | null;
  staffName?: string;
  wechatId?: string;
  unit?: string;
  capacity?: number | null;
  minPeople?: number | null;
  days?: number | null;
  name?: string;
  category?: string;
  phone?: string;
  couponCode?: string;
  /** optional external link (all four types) */
  linkUrl?: string | null;
}

/** Minimal structural delegate shared by the four Prisma models. */
export interface ContentDelegate {
  findUnique(args: { where: { id: string } }): Promise<ContentRow | null>;
  findMany(args: { where?: object; orderBy?: object | object[]; take?: number; skip?: number; cursor?: { id: string }; select?: object }): Promise<ContentRow[]>;
  create(args: { data: object }): Promise<ContentRow>;
  update(args: { where: { id: string }; data: object }): Promise<ContentRow>;
  updateMany(args: { where: object; data: object }): Promise<{ count: number }>;
  delete(args: { where: { id: string } }): Promise<ContentRow>;
  count(args: { where?: object }): Promise<number>;
}

export function delegate(db: DbLike, type: ContentType): ContentDelegate {
  switch (type) {
    case "SHOP_ITEM":
      return db.shopItem as unknown as ContentDelegate;
    case "TOUR":
      return db.tour as unknown as ContentDelegate;
    case "TRAVEL_PRODUCT":
      return db.travelProduct as unknown as ContentDelegate;
    case "PARTNER":
      return db.partner as unknown as ContentDelegate;
  }
}

export function ownerRef(type: ContentType, r: ContentRow): ContentOwnerRef {
  return { type, id: r.id, status: r.status, sellerType: r.sellerType ?? null, sellerId: r.sellerId ?? null, agencyId: r.agencyId ?? null };
}

export interface ContentFull {
  type: ContentType;
  row: ContentRow;
  i18n: ContentI18n[];
  media: Media[];
}

export async function loadContent(db: DbLike, type: ContentType, id: string): Promise<ContentFull | null> {
  const row = await delegate(db, type).findUnique({ where: { id } });
  if (!row) return null;
  // sequential: `db` may be an interactive transaction (one pg client)
  const i18n = await db.contentI18n.findMany({ where: { ownerType: type, ownerId: id } });
  const media = await db.media.findMany({ where: { ownerType: type, ownerId: id }, orderBy: [{ category: "asc" }, { sort: "asc" }] });
  return { type, row, i18n, media };
}

/** i18n + media for many rows of one type (list pages) */
export async function loadMany(db: DbLike, type: ContentType, rows: ContentRow[], mediaWhere: Prisma.MediaWhereInput = {}): Promise<ContentFull[]> {
  const ids = rows.map((r) => r.id);
  if (!ids.length) return [];
  const i18n = await db.contentI18n.findMany({ where: { ownerType: type, ownerId: { in: ids } } });
  const media = await db.media.findMany({ where: { ownerType: type, ownerId: { in: ids }, ...mediaWhere }, orderBy: [{ category: "asc" }, { sort: "asc" }] });
  return rows.map((row) => ({ type, row, i18n: i18n.filter((x) => x.ownerId === row.id), media: media.filter((m) => m.ownerId === row.id) }));
}
