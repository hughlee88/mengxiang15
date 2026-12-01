/**
 * How a party type's payee account is found (PartyResolver → which table the account lives in).
 * This maps resolver MECHANISMS to account tables; it does not name any party.
 */
import { AccountKind, PartyResolver } from "../db/generated/enums";

/** "BY_PRODUCT": depends on the product's supplier (seller user / agency / partner); "EXPLICIT": chosen per row. */
export type ResolverAccount = AccountKind | null | "BY_PRODUCT" | "EXPLICIT";

export const RESOLVER_ACCOUNT_KIND: Record<PartyResolver, ResolverAccount> = {
  [PartyResolver.OFFICE]: AccountKind.OFFICE,
  [PartyResolver.ATTRIBUTED_STORE]: AccountKind.STORE,
  [PartyResolver.ASSIGNED_INTERPRETER]: AccountKind.USER,
  [PartyResolver.PRODUCT_SUPPLIER]: "BY_PRODUCT",
  [PartyResolver.PLATFORM]: null,
  [PartyResolver.MANUAL]: "EXPLICIT",
};

/** true when the resolver means "no payee account" (the platform keeps the share). */
export function resolverHasNoAccount(r: PartyResolver): boolean {
  return RESOLVER_ACCOUNT_KIND[r] === null;
}

export const ACCOUNT_KINDS = Object.values(AccountKind) as AccountKind[];
