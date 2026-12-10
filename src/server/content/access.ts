/**
 * Content ownership (pure). Call AFTER the coarse role/action check (permissions.ts).
 *  - ADMIN: everything
 *  - INTERPRETER: read content that has been submitted (not draft) — for translation review only
 *  - SELLER: own shop items (sellerType SELLER, sellerId = user id)
 *  - AGENCY: own tours and travel products (agencyId = user's agency)
 *  - ADVERTISER: own partner page (partner id = user's partnerId)
 *  - everyone else (BROKER, STORE, CUSTOMER): nothing
 * Foreign content is answered with 404 (not 403) so ids are not confirmed.
 */
import type { ContentType } from "@/lib/content-fields";
import { forbidden, notFound } from "../errors";
import { can, type Action } from "../rbac/permissions";
import { partnerBlocked, type AccessMode, type Actor } from "../rbac/ownership";

export interface ContentOwnerRef {
  type: ContentType;
  id: string;
  status: string;
  sellerType?: string | null;
  sellerId?: string | null;
  agencyId?: string | null;
}

/** supplier action that lets a role manage its own content of a type */
export const OWN_ACTION: Record<ContentType, Action> = {
  SHOP_ITEM: "shop:manage_own",
  TOUR: "tour:manage_own",
  TRAVEL_PRODUCT: "tour:manage_own",
  PARTNER: "partner:manage_own",
};

export function isOwner(actor: Actor, c: ContentOwnerRef): boolean {
  switch (actor.role) {
    case "SELLER":
      return c.type === "SHOP_ITEM" && c.sellerType === "SELLER" && !!c.sellerId && c.sellerId === actor.id;
    case "AGENCY":
      return (c.type === "TOUR" || c.type === "TRAVEL_PRODUCT") && !!actor.agencyId && c.agencyId === actor.agencyId;
    case "ADVERTISER":
      return c.type === "PARTNER" && !!actor.partnerId && c.id === actor.partnerId;
    default:
      return false;
  }
}

export function canAccessContent(actor: Actor, c: ContentOwnerRef, mode: AccessMode): boolean {
  if (partnerBlocked(actor)) return false;
  if (actor.role === "ADMIN") return true;
  if (actor.role === "INTERPRETER") return mode === "read" && c.status !== "draft";
  if (!can(actor.role, OWN_ACTION[c.type])) return false;
  return isOwner(actor, c);
}

export function assertContentAccess(actor: Actor, c: ContentOwnerRef | null, mode: AccessMode) {
  if (!c) throw notFound();
  if (!canAccessContent(actor, c, "read")) throw notFound();
  if (mode === "write" && !canAccessContent(actor, c, "write")) throw forbidden();
}

/** Prisma `where` fragment for content lists (AND-ed with filters so a filter never widens the scope). */
export function contentScope(actor: Actor, type: ContentType): Record<string, unknown> {
  if (partnerBlocked(actor)) return { id: "__none__" };
  switch (actor.role) {
    case "ADMIN":
      return {};
    case "INTERPRETER":
      return { status: { not: "draft" } };
    case "SELLER":
      return type === "SHOP_ITEM" ? { sellerType: "SELLER", sellerId: actor.id } : { id: "__none__" };
    case "AGENCY":
      return type === "TOUR" || type === "TRAVEL_PRODUCT" ? { agencyId: actor.agencyId ?? "__none__" } : { id: "__none__" };
    case "ADVERTISER":
      return type === "PARTNER" ? { id: actor.partnerId ?? "__none__" } : { id: "__none__" };
    default:
      return { id: "__none__" };
  }
}

/** Who may create content of a type (ADMIN any; SELLER shop items; AGENCY tours / travel products). Partners: ADMIN only. */
export function canCreateContent(actor: Actor, type: ContentType): boolean {
  if (partnerBlocked(actor)) return false;
  if (can(actor.role, "content:manage")) return true;
  if (type === "PARTNER") return false;
  if (!can(actor.role, OWN_ACTION[type])) return false;
  if (actor.role === "AGENCY") return !!actor.agencyId;
  return actor.role === "SELLER" && type === "SHOP_ITEM";
}
