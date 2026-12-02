/**
 * How a party type's payee account is found (PartyResolver → which table the account lives in).
 * This maps resolver MECHANISMS to account tables; it does not name any party.
 */
import { ApiError } from "../errors";
import type { Db, Tx } from "../db";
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

type AccountLookupDb = Pick<Db, "brokerOffice" | "store" | "user" | "agency" | "partner"> | Tx;

/** Existence lookup per account table (account kind → row with that id, or null). */
export const ACCOUNT_TABLE: Record<AccountKind, (db: AccountLookupDb, id: string) => Promise<unknown>> = {
  [AccountKind.OFFICE]: (db, id) => db.brokerOffice.findUnique({ where: { id }, select: { id: true } }),
  [AccountKind.STORE]: (db, id) => db.store.findUnique({ where: { id }, select: { id: true } }),
  [AccountKind.USER]: (db, id) => db.user.findUnique({ where: { id }, select: { id: true } }),
  [AccountKind.AGENCY]: (db, id) => db.agency.findUnique({ where: { id }, select: { id: true } }),
  [AccountKind.PARTNER]: (db, id) => db.partner.findUnique({ where: { id }, select: { id: true } }),
};

/** 400 ACCOUNT_NOT_FOUND when a row names an account that does not exist (row index in details). */
export async function assertAccountsExist(db: AccountLookupDb, rows: readonly { accountKind: AccountKind | null; accountId: string | null }[]) {
  for (const [i, r] of rows.entries()) {
    if (r.accountKind && r.accountId && !(await ACCOUNT_TABLE[r.accountKind](db, r.accountId))) {
      throw new ApiError(400, "ACCOUNT_NOT_FOUND", "대상 계정을 찾을 수 없습니다.", { row: i, accountKind: r.accountKind, accountId: r.accountId });
    }
  }
}
