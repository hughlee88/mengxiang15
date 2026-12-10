/**
 * Commerce inquiry targets (SHOP → shop item, TOUR → travel product, AD → partner page) and who supplies them.
 * Only approved content of an active partner (거래 중단 → hidden, src/server/partner-status.ts) can be inquired about.
 * Supplier accounts are notified (no customer personal data in the
 * message) but cannot open the inquiry: the platform consultant contacts the customer (HANDOFF 4장 6번).
 */
import type { ContentType } from "@/lib/content-fields";
import type { Db, Tx } from "../db";
import { contentPartnerActive } from "../partner-status";

type DbLike = Db | Tx;

export const CONTENT_TARGET_TYPE: Record<ContentType, string> = { SHOP_ITEM: "shop_item", TOUR: "tour", TRAVEL_PRODUCT: "travel_product", PARTNER: "partner" };
export const TARGET_CONTENT_TYPE: Record<string, ContentType> = Object.fromEntries(Object.entries(CONTENT_TARGET_TYPE).map(([k, v]) => [v, k as ContentType]));

export interface CommerceTarget {
  type: ContentType;
  id: string;
  titleKo: string;
  soldOut: boolean;
  capacity: number | null;
  minPeople: number | null;
  /** SHOP: seller user (SELLER items); TOUR: agency; AD: partner */
  sellerUserId: string | null;
  agencyId: string | null;
  partnerId: string | null;
}

const KIND_TYPE = { SHOP: "SHOP_ITEM", TOUR: "TRAVEL_PRODUCT", AD: "PARTNER" } as const;

async function titleKo(db: DbLike, type: ContentType, id: string) {
  return (await db.contentI18n.findUnique({ where: { ownerType_ownerId_lang: { ownerType: type, ownerId: id, lang: "ko" } }, select: { title: true } }))?.title ?? "";
}

export async function loadCommerceTarget(db: DbLike, kind: "SHOP" | "TOUR" | "AD", id: string): Promise<CommerceTarget | null> {
  const type = KIND_TYPE[kind];
  const base = { type, id, capacity: null, minPeople: null, sellerUserId: null, agencyId: null, partnerId: null, soldOut: false };
  if (type === "SHOP_ITEM") {
    const r = await db.shopItem.findUnique({ where: { id }, select: { status: true, stock: true, sellerType: true, sellerId: true, shopSupplierId: true } });
    if (!r || r.status !== "approved" || !(await contentPartnerActive(db, type, r))) return null;
    return { ...base, titleKo: await titleKo(db, type, id), soldOut: r.stock <= 0, sellerUserId: r.sellerType === "SELLER" ? r.sellerId : null };
  }
  if (type === "TRAVEL_PRODUCT") {
    const r = await db.travelProduct.findUnique({ where: { id }, select: { status: true, capacity: true, minPeople: true, agencyId: true } });
    if (!r || r.status !== "approved" || !(await contentPartnerActive(db, type, r))) return null;
    return { ...base, titleKo: await titleKo(db, type, id), capacity: r.capacity, minPeople: r.minPeople, agencyId: r.agencyId };
  }
  const r = await db.partner.findUnique({ where: { id }, select: { status: true, name: true } });
  if (!r || r.status !== "approved") return null;
  return { ...base, titleKo: (await titleKo(db, type, id)) || r.name, partnerId: id };
}

/** active supplier login accounts to notify (seller user / agency staff / advertiser accounts) */
export async function supplierUserIds(db: DbLike, t: CommerceTarget): Promise<string[]> {
  const or: object[] = [];
  if (t.sellerUserId) or.push({ id: t.sellerUserId, role: "SELLER" });
  if (t.agencyId) or.push({ agencyId: t.agencyId, role: "AGENCY" });
  if (t.partnerId) or.push({ partnerId: t.partnerId, role: "ADVERTISER" });
  if (!or.length) return [];
  return (await db.user.findMany({ where: { status: "ACTIVE", OR: or }, select: { id: true }, orderBy: { createdAt: "asc" } })).map((u) => u.id);
}
