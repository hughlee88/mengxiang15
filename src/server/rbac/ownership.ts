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
}

export type AccessMode = "read" | "write";

export function canAccessListing(actor: Actor, listing: { officeId: string; status: string }, mode: AccessMode): boolean {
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
  interpreterId: string | null;
  storeId: string | null;
  userId: string | null;
}

export function canAccessInquiry(actor: Actor, inq: InquiryOwnership): boolean {
  switch (actor.role) {
    case "ADMIN":
      return true;
    case "BROKER":
      return !!actor.officeId && inq.officeId === actor.officeId;
    case "INTERPRETER":
      return inq.interpreterId === actor.id;
    case "STORE":
      return !!actor.storeId && inq.storeId === actor.storeId;
    case "CUSTOMER":
      return !!inq.userId && inq.userId === actor.id;
    default:
      return false;
  }
}

export function inquiryScope(actor: Actor): Record<string, unknown> {
  switch (actor.role) {
    case "ADMIN":
      return {};
    case "BROKER":
      return { officeId: actor.officeId ?? "__none__" };
    case "INTERPRETER":
      return { interpreterId: actor.id };
    case "STORE":
      return { storeId: actor.storeId ?? "__none__" };
    case "CUSTOMER":
      return { userId: actor.id };
    default:
      return { id: "__none__" };
  }
}

export function canAccessStore(actor: Actor, storeId: string): boolean {
  if (actor.role === "ADMIN") return true;
  if (actor.role === "STORE") return !!actor.storeId && actor.storeId === storeId;
  return false;
}

export function assertStoreAccess(actor: Actor, storeId: string) {
  if (!canAccessStore(actor, storeId)) throw forbidden();
}

export function canAccessOffice(actor: Actor, officeId: string, mode: AccessMode): boolean {
  if (actor.role === "ADMIN") return true;
  if (actor.role === "BROKER") return !!actor.officeId && actor.officeId === officeId;
  return mode === "read" && actor.role === "INTERPRETER";
}
