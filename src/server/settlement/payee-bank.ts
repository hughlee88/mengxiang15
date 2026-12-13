/**
 * 지급 계좌 표시 (where to send a payout). Display only — no settlement value is read or changed here.
 *
 *  - payeeBanks(): the payee's bank + account number MASKED (last 4 digits) + holder, per (account kind, id), from the
 *    account tables that hold a bank account: QR store (stores), travel agency (agencies), direct seller user
 *    (seller_payout_accounts). Other kinds (office, user without a seller account e.g. an interpreter, partner) have no
 *    account field → null ("계좌 미등록"). No access log: nothing sensitive is returned.
 *  - supplierBankMemos(): 상품 공급자 settlement-account memo (free text) with every digit but the last 4 masked.
 *  - revealPayeeBank(): the FULL account of one payee (or one 상품 공급자 memo) — ADMIN only, every read is written to
 *    pii_access_logs (same rule as the store / agency / seller-account detail reads).
 *  - transferList(): 이체 목록 of a month's PENDING real-estate payouts with FULL account numbers — ADMIN only, one
 *    pii_access_logs row per payee account read.
 */
import { z } from "zod";
import { logPiiAccess } from "../audit";
import { forbidden, notFound } from "../errors";
import type { Db, Tx } from "../db";
import { AccountKind, Role } from "../db/generated/enums";
import type { Actor } from "../rbac/ownership";
import { can } from "../rbac/permissions";

type DbLike = Db | Tx;

export interface PayeeBankMasked {
  bankName: string;
  /** "****1234" — last 4 digits only */
  accountMasked: string;
  holder: string;
}
export interface PayeeBankFull {
  bankName: string;
  bankAccount: string;
  holder: string;
}

/** account number → "****" + last 4 digits ("" when there is no digit) */
export function maskAccountNo(v: string | null | undefined): string {
  const d = (v ?? "").replace(/\D/g, "");
  if (!d) return "";
  return `****${d.slice(-4)}`;
}

/** free text: every digit except the last 4 digits of the text becomes * (separators and words stay) */
export function maskDigitsInText(v: string | null | undefined): string {
  const s = v ?? "";
  const total = (s.match(/\d/g) ?? []).length;
  let seen = 0;
  return s.replace(/\d/g, (c) => (++seen > total - 4 ? c : "*"));
}

/** bank fields present? (all three columns default to "") */
const hasAccount = (r: { bankAccount: string } | null | undefined) => !!r && r.bankAccount.replace(/\D/g, "").length > 0;

/** table + PII target type of the kinds that carry a bank account */
const BANK_TARGET: Partial<Record<AccountKind, string>> = {
  [AccountKind.STORE]: "store",
  [AccountKind.AGENCY]: "agency",
  [AccountKind.USER]: "seller_account",
};
export const PAYEE_BANK_PII_FIELDS = ["bankName", "bankAccount", "accountHolder"];

type BankRow = { id: string; bankName: string; bankAccount: string; accountHolder: string };

async function bankRows(db: DbLike, kind: AccountKind, ids: string[]): Promise<BankRow[]> {
  if (!ids.length) return [];
  const sel = { bankName: true, bankAccount: true, accountHolder: true } as const;
  if (kind === AccountKind.STORE) return db.store.findMany({ where: { id: { in: ids } }, select: { id: true, ...sel } });
  if (kind === AccountKind.AGENCY) return db.agency.findMany({ where: { id: { in: ids } }, select: { id: true, ...sel } });
  if (kind === AccountKind.USER) {
    const rows = await db.sellerPayoutAccount.findMany({ where: { userId: { in: ids } }, select: { userId: true, ...sel } });
    return rows.map(({ userId, ...r }) => ({ id: userId, ...r }));
  }
  return [];
}

/**
 * Where to send a payee's money (display): REGISTERED (bank + masked number + holder), MISSING (계좌 미등록), or
 * EXTERNAL — a user account that is not a direct seller (assigned interpreter): its payout account is managed outside
 * the app (owner decision 2026-12-13), so nothing is missing and there is nothing to reveal.
 */
export type PayeeBankView = ({ status: "REGISTERED" } & PayeeBankMasked) | { status: "MISSING" } | { status: "EXTERNAL" };

/**
 * Bank view per payee, key `${accountKind}:${accountId}` (same key as accountNames). Sequential queries (db may be a
 * transaction).
 */
export async function payeeBanks(db: DbLike, accounts: readonly { accountKind: string | null; accountId: string | null }[]): Promise<Map<string, PayeeBankView>> {
  const m = new Map<string, PayeeBankView>();
  for (const a of accounts) if (a.accountKind && a.accountId) m.set(`${a.accountKind}:${a.accountId}`, { status: "MISSING" });
  const userIds = [...new Set(accounts.filter((a) => a.accountKind === AccountKind.USER && a.accountId).map((a) => a.accountId!))];
  if (userIds.length) {
    for (const u of await db.user.findMany({ where: { id: { in: userIds }, role: { not: Role.SELLER } }, select: { id: true } })) m.set(`${AccountKind.USER}:${u.id}`, { status: "EXTERNAL" });
  }
  for (const kind of Object.keys(BANK_TARGET) as AccountKind[]) {
    const ids = [...new Set(accounts.filter((a) => a.accountKind === kind && a.accountId).map((a) => a.accountId!))];
    for (const r of await bankRows(db, kind, ids)) {
      if (hasAccount(r)) m.set(`${kind}:${r.id}`, { status: "REGISTERED", bankName: r.bankName, accountMasked: maskAccountNo(r.bankAccount), holder: r.accountHolder });
    }
  }
  return m;
}

/** 상품 공급자 settlement-account memo, digits masked (null = no memo) */
export async function supplierBankMemos(db: DbLike, ids: readonly string[]): Promise<Map<string, string | null>> {
  const uniq = [...new Set(ids)];
  const m = new Map<string, string | null>(uniq.map((id) => [id, null]));
  if (!uniq.length) return m;
  for (const s of await db.shopSupplier.findMany({ where: { id: { in: uniq } }, select: { id: true, bankMemo: true } })) {
    m.set(s.id, s.bankMemo.trim() ? maskDigitsInText(s.bankMemo.trim()) : null);
  }
  return m;
}

export const revealBodySchema = z.union([
  z.object({ accountKind: z.enum(AccountKind), accountId: z.string().trim().min(1).max(40) }).strict(),
  z.object({ shopSupplierId: z.string().trim().min(1).max(40) }).strict(),
]);

/**
 * POST /api/admin/settlement/payee-bank {accountKind, accountId} | {shopSupplierId} — ADMIN: the full account (PII read
 * logged, purpose settlement.payee_bank). 404 when the payee does not exist; registered:false when no account is entered.
 */
export async function revealPayeeBank(db: Db, actor: Actor, body: unknown, ip?: string) {
  const b = revealBodySchema.parse(body);
  if ("shopSupplierId" in b) {
    if (!can(actor.role, "supplier:manage")) throw forbidden();
    const s = await db.shopSupplier.findUnique({ where: { id: b.shopSupplierId }, select: { id: true, bankMemo: true } });
    if (!s) throw notFound();
    await logPiiAccess(db, { actor, targetType: "shop_supplier", targetId: s.id, fields: ["bankMemo"], purpose: "settlement.payee_bank", ip });
    return { registered: !!s.bankMemo.trim(), memo: s.bankMemo };
  }
  if (!can(actor.role, "settlement:manage")) throw forbidden();
  const target = BANK_TARGET[b.accountKind];
  if (!target) return { registered: false as const, bankName: "", bankAccount: "", holder: "" };
  if (b.accountKind === AccountKind.USER) {
    const u = await db.user.findUnique({ where: { id: b.accountId }, select: { role: true } });
    if (!u) throw notFound();
    // not a direct seller (assigned interpreter): account managed outside the app — nothing read, nothing logged
    if (u.role !== Role.SELLER) return { registered: false as const, external: true as const, bankName: "", bankAccount: "", holder: "" };
  }
  const [r] = await bankRows(db, b.accountKind, [b.accountId]);
  if (!r && b.accountKind !== AccountKind.USER) throw notFound();
  await logPiiAccess(db, { actor, targetType: target, targetId: b.accountId, fields: PAYEE_BANK_PII_FIELDS, purpose: "settlement.payee_bank", ip });
  const full: PayeeBankFull = { bankName: r?.bankName ?? "", bankAccount: r?.bankAccount ?? "", holder: r?.accountHolder ?? "" };
  return { registered: hasAccount(r), ...full };
}

export const TRANSFER_CSV_COLUMNS = ["정산 월", "당사자", "받는 곳", "은행", "계좌번호", "예금주", "금액", "지급 기한", "지급 건 ID"] as const;

/**
 * 이체 목록 (CSV rows) of a month's PENDING payouts — FULL account numbers. ADMIN only; one PII log row per payee account
 * read (purpose settlement.transfer_list). Payees without an account get empty bank cells ("계좌 미등록").
 */
export async function transferList(
  db: Db, actor: Actor,
  payouts: readonly { id: string; month: string; partyName: string; accountKind: string; accountId: string; accountName: string | null; total: number; dueDate: string; status: string }[],
  ip?: string,
) {
  if (!can(actor.role, "settlement:manage")) throw forbidden();
  const pending = payouts.filter((p) => p.status === "PENDING");
  const full = new Map<string, BankRow>();
  for (const kind of Object.keys(BANK_TARGET) as AccountKind[]) {
    const ids = [...new Set(pending.filter((p) => p.accountKind === kind).map((p) => p.accountId))];
    for (const r of await bankRows(db, kind, ids)) {
      full.set(`${kind}:${r.id}`, r);
      await logPiiAccess(db, { actor, targetType: BANK_TARGET[kind]!, targetId: r.id, fields: PAYEE_BANK_PII_FIELDS, purpose: "settlement.transfer_list", ip });
    }
  }
  const userIds = [...new Set(pending.filter((p) => p.accountKind === AccountKind.USER).map((p) => p.accountId))];
  const external = new Set(userIds.length ? (await db.user.findMany({ where: { id: { in: userIds }, role: { not: Role.SELLER } }, select: { id: true } })).map((u) => u.id) : []);
  return pending.map((p) => {
    const r = full.get(`${p.accountKind}:${p.accountId}`);
    const ok = hasAccount(r);
    const none = p.accountKind === AccountKind.USER && external.has(p.accountId) ? "앱 밖에서 관리" : "계좌 미등록";
    return [p.month, p.partyName, p.accountName ?? p.accountId, ok ? r!.bankName : none, ok ? r!.bankAccount : "", ok ? r!.accountHolder : "", p.total, p.dueDate, p.id] as (string | number)[];
  });
}
