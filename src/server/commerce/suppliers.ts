/**
 * 상품공급자·판매자 (owner decision 2026-12-09) — ADMIN only (action supplier:manage).
 *
 *  · 상품 공급자 (shop_suppliers): businesses the platform buys platform-listed shop items from. No login account.
 *    List = masked contact; detail = full record, PII-logged (pii_access_logs). Create / update are audited
 *    (shop_supplier.create / shop_supplier.update, before / after). Never deleted — deactivate (active = false);
 *    an inactive supplier cannot be chosen for an item it is not already set on.
 *    List figures: items (all / approved / without cost), purchase totals of last month and this month (purchase cost
 *    rows of the KST month, fulfilments − returns, any statement state) and not yet in a statement.
 *  · 직접 판매자 (SELLER user accounts): read-only overview — items count, the platform fee of their items (current
 *    product fee split; rates are edited per item in the shop item editor), sales this month. Accounts are managed in
 *    '사무소·직원 계정'.
 *    Settlement bank account (seller_payout_accounts, owner decision 2026-12-12): ADMIN enters it here. The list shows it
 *    masked; the full read is PII-logged, saves are audited (seller_account.update, before / after).
 */
import { z } from "zod";
import { moneyToApi } from "@/lib/money";
import { logPiiAccess, writeAudit } from "../audit";
import { ApiError, forbidden, notFound } from "../errors";
import type { Db, ShopSupplier, Tx } from "../db";
import { can } from "../rbac/permissions";
import type { Actor } from "../rbac/ownership";
import { kstMonthOf, prevMonth } from "../settlement/months";
import { getSetting } from "../settings";
import { createStaffUser } from "../users";

const ZERO = BigInt(0);

const fields = {
  /** 업체명 */
  name: z.string().trim().min(1, "업체명을 입력하세요.").max(80),
  /** 사업자등록번호 (optional) */
  bizRegNo: z.string().trim().max(20).regex(/^[0-9-]*$/, "사업자등록번호는 숫자와 - 만 입력합니다."),
  /** 담당자 */
  contactName: z.string().trim().max(60),
  phone: z.string().trim().max(30).regex(/^[0-9+\-\s()]*$/, "전화번호 형식"),
  email: z.union([z.literal(""), z.string().trim().email("이메일 형식").max(200)]),
  /** 정산 계좌 메모 (staff-only free text) */
  bankMemo: z.string().trim().max(300),
  memo: z.string().trim().max(1000),
  active: z.boolean(),
};
export const supplierCreateSchema = z
  .object({ ...fields, ...Object.fromEntries(Object.entries(fields).filter(([k]) => k !== "name").map(([k, v]) => [k, v.optional()])) })
  .strict();
export const supplierPatchSchema = z.object(Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.optional()]))).strict();

/** sensitive fields (full reads are PII-logged) */
export const SUPPLIER_PII_FIELDS = ["bizRegNo", "contactName", "phone", "email", "bankMemo"];

const maskDigits = (v: string, keep = 4) => {
  const d = v.replace(/\D/g, "");
  return d ? "*".repeat(Math.max(d.length - keep, 0)) + d.slice(-keep) : "";
};
const maskEmail = (v: string) => {
  const [u, h] = v.split("@");
  return u && h ? `${u.slice(0, 1)}***@${h}` : "";
};

function assertManager(actor: Actor) {
  if (!can(actor.role, "supplier:manage")) throw forbidden();
}

type Figures = { items: number; approvedItems: number; itemsWithoutCost: number; payableThisMonth: bigint; payableLastMonth: bigint; unsettled: bigint };

function listView(s: ShopSupplier, f: Figures | undefined) {
  return {
    id: s.id,
    name: s.name,
    active: s.active,
    contactName: s.contactName ? s.contactName.slice(0, 1) + "*" : "",
    phoneMasked: maskDigits(s.phone),
    emailMasked: maskEmail(s.email),
    hasBizRegNo: !!s.bizRegNo,
    items: f?.items ?? 0,
    approvedItems: f?.approvedItems ?? 0,
    itemsWithoutCost: f?.itemsWithoutCost ?? 0,
    /** purchase cost recognised this KST month (fulfilments − returns), in or out of a statement */
    payableThisMonth: moneyToApi(f?.payableThisMonth ?? ZERO),
    /** the same for the previous KST month (지난달 매입) */
    payableLastMonth: moneyToApi(f?.payableLastMonth ?? ZERO),
    /** recognised but not yet in a closed statement (all months) */
    unsettled: moneyToApi(f?.unsettled ?? ZERO),
    updatedAt: s.updatedAt.toISOString(),
  };
}

function fullView(s: ShopSupplier, f: Figures | undefined) {
  return { ...listView(s, f), bizRegNo: s.bizRegNo, contactName: s.contactName, phone: s.phone, email: s.email, bankMemo: s.bankMemo, memo: s.memo, createdAt: s.createdAt.toISOString(), createdBy: s.createdBy, updatedBy: s.updatedBy };
}

async function figures(db: Db, ids: string[], now: Date): Promise<Map<string, Figures>> {
  const out = new Map<string, Figures>();
  if (!ids.length) return out;
  const f = (id: string) => {
    const x = out.get(id) ?? { items: 0, approvedItems: 0, itemsWithoutCost: 0, payableThisMonth: ZERO, payableLastMonth: ZERO, unsettled: ZERO };
    out.set(id, x);
    return x;
  };
  const month = kstMonthOf(now);
  const lastMonth = prevMonth(month);
  const [items, thisMonth, prev, open] = await Promise.all([
    db.shopItem.findMany({ where: { shopSupplierId: { in: ids } }, select: { shopSupplierId: true, status: true, unitCost: true } }),
    db.orderPurchaseCost.groupBy({ by: ["shopSupplierId"], where: { shopSupplierId: { in: ids }, month }, _sum: { amount: true } }),
    db.orderPurchaseCost.groupBy({ by: ["shopSupplierId"], where: { shopSupplierId: { in: ids }, month: lastMonth }, _sum: { amount: true } }),
    db.orderPurchaseCost.groupBy({ by: ["shopSupplierId"], where: { shopSupplierId: { in: ids }, statementId: null }, _sum: { amount: true } }),
  ]);
  for (const it of items) {
    const x = f(it.shopSupplierId!);
    x.items += 1;
    if (it.status === "approved") x.approvedItems += 1;
    if (it.unitCost === null) x.itemsWithoutCost += 1;
  }
  for (const r of thisMonth) f(r.shopSupplierId!).payableThisMonth = r._sum.amount ?? ZERO;
  for (const r of prev) f(r.shopSupplierId!).payableLastMonth = r._sum.amount ?? ZERO;
  for (const r of open) f(r.shopSupplierId!).unsettled = r._sum.amount ?? ZERO;
  return out;
}

/** GET /api/admin/shop-suppliers — list (masked contact) + figures. Also feeds the item editor's supplier choice. */
export async function listSuppliers(db: Db, actor: Actor, now = new Date()) {
  assertManager(actor);
  const rows = await db.shopSupplier.findMany({ orderBy: [{ active: "desc" }, { name: "asc" }, { id: "asc" }], take: 500 });
  const figs = await figures(db, rows.map((r) => r.id), now);
  const ownStock = await db.shopItem.count({ where: { sellerType: "PLATFORM", purchaseSource: "OWN_STOCK" } });
  const legacy = await db.shopItem.count({ where: { sellerType: "PLATFORM", OR: [{ purchaseSource: null }, { unitCost: null }] } });
  return {
    month: kstMonthOf(now),
    lastMonth: prevMonth(kstMonthOf(now)),
    /** supplier statements are paid by this day of the next month (setting payout.dueDay, same as sellers) */
    payoutDueDay: await getSetting(db, "payout.dueDay", now),
    items: rows.map((r) => listView(r, figs.get(r.id))),
    /** 플랫폼 자체 재고 items / PLATFORM items without source or cost (매입가 미입력) */
    platformItems: { ownStock, withoutPurchaseInfo: legacy },
  };
}

/** GET /api/admin/shop-suppliers/:id — full record (PII-logged) */
export async function getSupplier(db: Db, actor: Actor, id: string, ip?: string, purpose = "admin.shop_suppliers.detail", now = new Date()) {
  assertManager(actor);
  const s = await db.shopSupplier.findUnique({ where: { id } });
  if (!s) throw notFound();
  await logPiiAccess(db, { actor, targetType: "shop_supplier", targetId: id, fields: SUPPLIER_PII_FIELDS, purpose, ip });
  return fullView(s, (await figures(db, [id], now)).get(id));
}

/** POST /api/admin/shop-suppliers — 201 full view */
export async function createSupplier(db: Db, actor: Actor, body: unknown, ip?: string) {
  assertManager(actor);
  const b = supplierCreateSchema.parse(body) as z.infer<typeof supplierCreateSchema> & { name: string };
  const id = await db.$transaction(async (tx) => {
    const s = await tx.shopSupplier.create({ data: { ...b, createdBy: actor.id, updatedBy: actor.id } });
    await writeAudit(tx, { actor, action: "shop_supplier.create", targetType: "shop_supplier", targetId: s.id, after: s, ip });
    return s.id;
  });
  return getSupplier(db, actor, id, ip, "admin.shop_suppliers.create");
}

/** PATCH /api/admin/shop-suppliers/:id */
export async function updateSupplier(db: Db, actor: Actor, id: string, body: unknown, ip?: string) {
  assertManager(actor);
  const b = supplierPatchSchema.parse(body);
  const before = await db.shopSupplier.findUnique({ where: { id } });
  if (!before) throw notFound();
  const changed = Object.fromEntries(Object.entries(b).filter(([k, v]) => v !== undefined && (before as unknown as Record<string, unknown>)[k] !== v));
  if (Object.keys(changed).length)
    await db.$transaction(async (tx) => {
      const u = await tx.shopSupplier.updateMany({ where: { id, updatedAt: before.updatedAt }, data: { ...changed, updatedBy: actor.id } });
      if (u.count !== 1) throw new ApiError(409, "STATUS_CHANGED", "다른 사용자가 먼저 수정했습니다. 새로고침 후 다시 시도하세요.");
      await writeAudit(tx, {
        actor, action: "shop_supplier.update", targetType: "shop_supplier", targetId: id,
        before: Object.fromEntries(Object.keys(changed).map((k) => [k, (before as unknown as Record<string, unknown>)[k]])), after: changed, ip,
      });
    });
  return getSupplier(db, actor, id, ip, "admin.shop_suppliers.update");
}

// ───────────────────────────── 직접 판매자 (SELLER accounts) ─────────────────────────────

const maskName = (n: string | null) => (n ? n : "");

/**
 * GET /api/admin/shop-sellers — SELLER accounts with items count, the platform fee of their items (current product fee
 * split, platform-resolver rows; "+ 부가세" when the party type charges VAT) and this month's fulfilled sales.
 * Contact data is not returned (masked e-mail only) — full account data stays in '사무소·직원 계정'.
 */
export async function listSellers(db: Db, actor: Actor, now = new Date()) {
  assertManager(actor);
  const users = await db.user.findMany({ where: { role: "SELLER" }, select: { id: true, name: true, email: true, status: true, createdAt: true, sellerPayoutAccount: { select: { bankName: true, bankAccount: true } } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 500 });
  const ids = users.map((u) => u.id);
  const month = kstMonthOf(now);
  const [items, orders] = await Promise.all([
    ids.length ? db.shopItem.findMany({ where: { sellerType: "SELLER", sellerId: { in: ids } }, select: { id: true, sellerId: true, status: true } }) : [],
    ids.length
      ? db.order.findMany({ where: { sellerType: "SELLER", sellerId: { in: ids }, settleMonth: month }, select: { sellerId: true, paidAmount: true, refundAmount: true } })
      : [],
  ]);
  const itemIds = items.map((i) => i.id);
  const versions = itemIds.length
    ? await db.productFeeSplitVersion.findMany({
        where: { ownerType: "SHOP_ITEM", ownerId: { in: itemIds }, effectiveFrom: { lte: now } },
        orderBy: [{ ownerId: "asc" }, { effectiveFrom: "desc" }, { version: "desc" }],
        include: { rows: { orderBy: { sort: "asc" }, include: { partyType: { select: { resolver: true, nameKo: true, vatOnFee: true } } } } },
      })
    : [];
  const current = new Map<string, (typeof versions)[number]>();
  for (const v of versions) if (!current.has(v.ownerId)) current.set(v.ownerId, v);
  const feeText = (v: (typeof versions)[number] | undefined) => {
    if (!v) return "배분 없음";
    const rows = v.rows.filter((r) => r.partyType.resolver === "PLATFORM");
    if (!rows.length) return "플랫폼 0%";
    return rows
      .map((r) => (r.mode === "PCT" ? `${r.partyType.nameKo} ${(r.valueBp ?? 0) / 100}%` : `${r.partyType.nameKo} 정액 ${Number(r.amountWon ?? ZERO).toLocaleString("ko-KR")}원`) + (r.partyType.vatOnFee ? " + 부가세" : ""))
      .join(", ");
  };
  return {
    month,
    items: users.map((u) => {
      const mine = items.filter((i) => i.sellerId === u.id);
      const fees = new Map<string, number>();
      for (const i of mine) {
        const t = feeText(current.get(i.id));
        fees.set(t, (fees.get(t) ?? 0) + 1);
      }
      const os = orders.filter((o) => o.sellerId === u.id);
      return {
        id: u.id,
        name: maskName(u.name),
        emailMasked: u.email ? maskEmail(u.email) : "",
        status: u.status,
        /** settlement account, masked (null = not entered) */
        account: u.sellerPayoutAccount?.bankAccount ? { bankName: u.sellerPayoutAccount.bankName, bankAccountMasked: maskDigits(u.sellerPayoutAccount.bankAccount) } : null,
        items: mine.length,
        approvedItems: mine.filter((i) => i.status === "approved").length,
        pendingItems: mine.filter((i) => i.status === "pending").length,
        /** platform fee of the seller's items (current split): [{ text, items }] */
        fees: [...fees.entries()].map(([text, n]) => ({ text, items: n })),
        /** orders fulfilled (settlement month) this KST month: count + paid − refunded */
        monthOrders: os.length,
        monthSales: moneyToApi(os.reduce((a, o) => a + (o.paidAmount ?? ZERO) - o.refundAmount, ZERO)),
        createdAt: u.createdAt.toISOString(),
      };
    }),
  };
}

// ───────────────────────────── 직접 판매자 정산 계좌 ─────────────────────────────

export const sellerAccountSchema = z
  .object({
    bankName: z.string().trim().max(40),
    bankAccount: z.string().trim().max(40).regex(/^[0-9\-\s]*$/, "계좌번호는 숫자와 - 만 입력합니다."),
    accountHolder: z.string().trim().max(60),
    bizRegNo: z.string().trim().max(20).regex(/^[0-9-]*$/, "사업자등록번호는 숫자와 - 만 입력합니다."),
  })
  .strict()
  .refine((b) => !b.bankAccount || (b.bankName && b.accountHolder), { message: "계좌번호를 넣으면 은행과 예금주도 입력하세요.", path: ["bankAccount"] });

const EMPTY_ACCOUNT = { bankName: "", bankAccount: "", accountHolder: "", bizRegNo: "" };

export const SELLER_ACCOUNT_PII_FIELDS = ["bankName", "bankAccount", "accountHolder", "bizRegNo"];

async function sellerUser(db: Db, id: string) {
  const u = await db.user.findUnique({ where: { id }, select: { id: true, role: true, name: true, email: true, phone: true, status: true, lockedUntil: true, mustChangePassword: true } });
  if (!u || u.role !== "SELLER") throw notFound();
  return u;
}

type SellerUserRow = { id: string; name: string | null; email: string | null; phone: string | null; status: string; lockedUntil: Date | null; mustChangePassword: boolean };
const accountView = (u: SellerUserRow, a: { bankName: string; bankAccount: string; accountHolder: string; bizRegNo: string; updatedAt: Date } | null) => ({
  userId: u.id,
  name: u.name ?? "",
  /** login account (ADMIN view) */
  email: u.email ?? "",
  phone: u.phone ?? "",
  status: u.status,
  locked: !!u.lockedUntil && u.lockedUntil.getTime() > Date.now(),
  mustChangePassword: u.mustChangePassword,
  bankName: a?.bankName ?? "",
  bankAccount: a?.bankAccount ?? "",
  accountHolder: a?.accountHolder ?? "",
  bizRegNo: a?.bizRegNo ?? "",
  updatedAt: a ? a.updatedAt.toISOString() : null,
});

/** GET /api/admin/shop-sellers/:id/account — ADMIN, full account (PII read logged) */
export async function getSellerAccount(db: Db, actor: Actor, id: string, ip?: string, purpose = "admin.shop_sellers.account") {
  assertManager(actor);
  const u = await sellerUser(db, id);
  const a = await db.sellerPayoutAccount.findUnique({ where: { userId: id } });
  await logPiiAccess(db, { actor, targetType: "seller_account", targetId: id, fields: SELLER_ACCOUNT_PII_FIELDS, purpose, ip });
  await logPiiAccess(db, { actor, targetType: "user", targetId: id, fields: ["email", "name", "phone"], purpose, ip });
  return accountView(u, a);
}

/** PUT /api/admin/shop-sellers/:id/account {bankName, bankAccount, accountHolder, bizRegNo} — ADMIN (audited) */
export async function putSellerAccount(db: Db, actor: Actor, id: string, body: unknown, ip?: string) {
  assertManager(actor);
  await sellerUser(db, id);
  const b = sellerAccountSchema.parse(body);
  await db.$transaction((tx) => applySellerAccount(tx, actor, id, b, ip));
  return getSellerAccount(db, actor, id, ip, "admin.shop_sellers.account.update");
}

/**
 * The seller account save itself (validated input, audited seller_account.update; no-op when nothing changed). Shared by
 * the ADMIN edit above and the approval of the seller's own change request (src/server/partner-changes.ts).
 */
export async function applySellerAccount(tx: Tx, actor: Actor, id: string, b: z.infer<typeof sellerAccountSchema>, ip: string | undefined) {
  const before = await tx.sellerPayoutAccount.findUnique({ where: { userId: id } });
  const pick = (x: typeof b) => ({ bankName: x.bankName, bankAccount: x.bankAccount, accountHolder: x.accountHolder, bizRegNo: x.bizRegNo });
  if (before && JSON.stringify(pick(before)) === JSON.stringify(pick(b))) return;
  await tx.sellerPayoutAccount.upsert({ where: { userId: id }, create: { userId: id, ...b, updatedBy: actor.id }, update: { ...b, updatedBy: actor.id } });
  await writeAudit(tx, { actor, action: "seller_account.update", targetType: "seller_account", targetId: id, before: before ? pick(before) : null, after: pick(b), ip });
}

/** the seller's own account, masked (내 정산) — never the full number */
export async function ownSellerAccountMasked(db: Db, userId: string) {
  const a = await db.sellerPayoutAccount.findUnique({ where: { userId } });
  return a?.bankAccount ? { bankName: a.bankName, bankAccountMasked: maskDigits(a.bankAccount), accountHolder: a.accountHolder } : null;
}

const registerSchema = z
  .object({
    /** 판매자 이름 (상호 또는 성명) */
    name: z.string().trim().min(1, "판매자 이름을 입력하세요.").max(60),
    email: z.string().trim().email("이메일 형식").max(200),
    password: z.string().max(200),
    phone: z.string().trim().max(30).regex(/^[0-9+\-\s()]*$/, "전화번호 형식").optional().nullable(),
    account: z.unknown().optional(),
  })
  .strict();

/**
 * POST /api/admin/shop-sellers — ADMIN registers a direct seller in one step (owner request 2026-12-13, like 여행사 등록):
 * SELLER login account (same rules as 직원 계정: password rules, first password must be changed, audited user.create)
 * + optional settlement account (validated BEFORE the account is created, saved right after; audited).
 */
export async function registerSeller(db: Db, actor: Actor, body: unknown, ip?: string) {
  assertManager(actor);
  if (!can(actor.role, "user:manage")) throw forbidden();
  const b = registerSchema.parse(body);
  const account = b.account === undefined || b.account === null ? null : sellerAccountSchema.parse(b.account);
  const u = await createStaffUser(actor, { role: "SELLER", email: b.email, password: b.password, name: b.name, phone: b.phone || null }, ip ?? "");
  if (account && JSON.stringify(account) !== JSON.stringify(EMPTY_ACCOUNT)) await putSellerAccount(db, actor, u.id, account, ip);
  return getSellerAccount(db, actor, u.id, ip, "admin.shop_sellers.register");
}
