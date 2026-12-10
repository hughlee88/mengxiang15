/**
 * Ownership checks. Call AFTER the role/action check.
 *  - BROKER: own officeId only
 *  - INTERPRETER: assigned inquiries only; listings read-only when not draft (for translation)
 *  - STORE: own storeId only
 *  - CUSTOMER: own userId only
 */
import { forbidden, notFound } from "../errors";
import type { Role } from "./permissions";

export interface Actor {
  id: string;
  role: Role;
  officeId?: string | null;
  storeId?: string | null;
  agencyId?: string | null;
  partnerId?: string | null;
  /**
   * BROKER / AGENCY: false when the actor's office / agency is deactivated (거래 중단, src/server/partner-status.ts).
   * Session users never carry false (the session is rejected, src/server/auth/session.ts); the scopes below deny it
   * anyway (defence in depth). undefined = not known → treated as active.
   */
  partnerActive?: boolean;
}

/** BROKER / AGENCY actor whose partner (office / agency) is known to be inactive */
export function partnerBlocked(actor: Actor): boolean {
  return (actor.role === "BROKER" || actor.role === "AGENCY") && actor.partnerActive === false;
}

/**
 * inquiry kinds an interpreter never sees or gets assigned (2026-12-09): 구해 주세요, 제휴 문의 (ADMIN only).
 * Travel inquiries routed to an agency (agencyId set, 2026-12-10) are excluded separately (the agency handles them).
 */
export const INTERPRETER_EXCLUDED_KINDS = ["FIND_REQUEST", "PARTNERSHIP"] as const;

export type AccessMode = "read" | "write";

/**
 * The caller's own payee account for settlement views (server-side; never taken from the request) and which extra
 * fields the role may see: STORE → own store (base fields only), BROKER → own office (+ fee detail of its contracts),
 * INTERPRETER → own user account (+ inquiry id). Other roles → null.
 */
export function ownPayeeAccount(actor: Actor): { accountKind: "STORE" | "OFFICE" | "USER"; accountId: string; view: { feeDetail: boolean; inquiryId: boolean } } | null {
  if (partnerBlocked(actor)) return null;
  if (actor.role === "STORE" && actor.storeId) return { accountKind: "STORE", accountId: actor.storeId, view: { feeDetail: false, inquiryId: false } };
  if (actor.role === "BROKER" && actor.officeId) return { accountKind: "OFFICE", accountId: actor.officeId, view: { feeDetail: true, inquiryId: true } };
  if (actor.role === "INTERPRETER") return { accountKind: "USER", accountId: actor.id, view: { feeDetail: false, inquiryId: true } };
  return null;
}

export function canAccessListing(actor: Actor, listing: { officeId: string; status: string }, mode: AccessMode): boolean {
  if (partnerBlocked(actor)) return false;
  switch (actor.role) {
    case "ADMIN":
      return true;
    case "BROKER":
      return !!actor.officeId && actor.officeId === listing.officeId;
    case "INTERPRETER":
      // translators read listings that have been submitted; they never write listing fields (i18n only)
      return mode === "read" && listing.status !== "draft";
    default:
      return false;
  }
}

/** Throws 404 (not 403) for listings the actor cannot see, so ids of other offices are not confirmed. */
export function assertListingAccess(actor: Actor, listing: { officeId: string; status: string } | null, mode: AccessMode) {
  if (!listing) throw notFound();
  if (!canAccessListing(actor, listing, "read")) throw notFound();
  if (mode === "write" && !canAccessListing(actor, listing, "write")) throw forbidden();
}

/** Prisma `where` fragment restricting listing queries to what the actor may see. */
export function listingScope(actor: Actor): Record<string, unknown> {
  if (partnerBlocked(actor)) return { id: "__none__" };
  switch (actor.role) {
    case "ADMIN":
      return {};
    case "BROKER":
      return { officeId: actor.officeId ?? "__none__" };
    case "INTERPRETER":
      return { status: { not: "draft" } };
    default:
      return { id: "__none__" };
  }
}

export interface InquiryOwnership {
  officeId: string | null;
  /** TOUR inquiries routed to a travel agency (2026-12-09) */
  agencyId?: string | null;
  kind?: string;
  interpreterId: string | null;
  storeId: string | null;
  userId: string | null;
}

export function canAccessInquiry(actor: Actor, inq: InquiryOwnership): boolean {
  if (partnerBlocked(actor)) return false;
  switch (actor.role) {
    case "ADMIN":
      return true;
    case "BROKER":
      return !!actor.officeId && inq.officeId === actor.officeId;
    case "INTERPRETER":
      // ADMIN-only kinds and agency travel inquiries are never shown to interpreters, even if mis-assigned
      return inq.interpreterId === actor.id && !(INTERPRETER_EXCLUDED_KINDS as readonly string[]).includes(inq.kind ?? "") && !inq.agencyId;
    case "STORE":
      return !!actor.storeId && inq.storeId === actor.storeId;
    case "AGENCY":
      // own agency's travel-product inquiries only — never shop / real estate / another agency
      return !!actor.agencyId && inq.agencyId === actor.agencyId && inq.kind === "TOUR";
    case "CUSTOMER":
      return !!inq.userId && inq.userId === actor.id;
    default:
      return false;
  }
}

export function inquiryScope(actor: Actor): Record<string, unknown> {
  if (partnerBlocked(actor)) return { id: "__none__" };
  switch (actor.role) {
    case "ADMIN":
      return {};
    case "BROKER":
      return { officeId: actor.officeId ?? "__none__" };
    case "INTERPRETER":
      // 구해 주세요 / 제휴 문의 are ADMIN-only (inquiries/service ADMIN_ONLY_KINDS) and agency travel inquiries belong to
      // the agency (2026-12-10) — excluded even if mis-assigned
      return { interpreterId: actor.id, kind: { notIn: [...INTERPRETER_EXCLUDED_KINDS] }, agencyId: null };
    case "STORE":
      return { storeId: actor.storeId ?? "__none__" };
    case "AGENCY":
      return { agencyId: actor.agencyId ?? "__none__", kind: "TOUR", targetType: "travel_product" };
    case "CUSTOMER":
      return { userId: actor.id };
    default:
      return { id: "__none__" };
  }
}

/** 여행 예약 실적 (travel_bookings) visible to the actor: ADMIN all, AGENCY own agency, nobody else */
export function bookingScope(actor: Actor): Record<string, unknown> {
  if (partnerBlocked(actor)) return { id: "__none__" };
  if (actor.role === "ADMIN") return {};
  if (actor.role === "AGENCY") return { agencyId: actor.agencyId ?? "__none__" };
  return { id: "__none__" };
}

export function canAccessStore(actor: Actor, storeId: string): boolean {
  if (actor.role === "ADMIN") return true;
  if (actor.role === "STORE") return !!actor.storeId && actor.storeId === storeId;
  return false;
}

export function canAccessOffice(actor: Actor, officeId: string, mode: AccessMode): boolean {
  if (partnerBlocked(actor)) return false;
  if (actor.role === "ADMIN") return true;
  if (actor.role === "BROKER") return !!actor.officeId && actor.officeId === officeId;
  return mode === "read" && actor.role === "INTERPRETER";
}

/** Owner of a commerce product (shop item / travel product / partner ad) for fee-split visibility. */
export interface CommerceOwner {
  ownerType: "SHOP_ITEM" | "TRAVEL_PRODUCT" | "PARTNER";
  ownerId: string;
  /** shop items: who sells it (SELLER → sellerId is the seller's user id; AGENCY → agency id) */
  sellerType?: string | null;
  sellerId?: string | null;
  /** travel products */
  agencyId?: string | null;
}

/**
 * Who may READ a product's fee split: ADMIN, or the supplier owning that product. STORE / BROKER / INTERPRETER /
 * CUSTOMER never (HANDOFF 3.6 B-4/B-5). Writing is ADMIN-only via the "feesplit:write" action.
 */
export function canReadProductFeeSplit(actor: Actor, o: CommerceOwner): boolean {
  if (partnerBlocked(actor)) return false;
  switch (actor.role) {
    case "ADMIN":
      return true;
    case "SELLER":
      return o.ownerType === "SHOP_ITEM" && o.sellerType === "SELLER" && !!o.sellerId && o.sellerId === actor.id;
    case "AGENCY":
      if (!actor.agencyId) return false;
      if (o.ownerType === "TRAVEL_PRODUCT") return o.agencyId === actor.agencyId;
      return o.ownerType === "SHOP_ITEM" && o.sellerType === "AGENCY" && o.sellerId === actor.agencyId;
    case "ADVERTISER":
      return o.ownerType === "PARTNER" && !!actor.partnerId && o.ownerId === actor.partnerId;
    default:
      return false;
  }
}
