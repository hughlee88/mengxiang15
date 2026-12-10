/**
 * Partner (제휴 상점) monthly fixed ad fees — ADMIN-recorded invoice per partner and month (platform revenue).
 * amount = 공급가액 (won); VAT on top at the tax.vat.bp in force at issue (rounded with commerce.rounding).
 * If the partner's fee split (product_fee_split_versions, owner PARTNER) has rows, the shares of the amount are computed
 * at issue and frozen in split_snapshot (PCT of the amount / FIXED, capped; remainder = platform). Phase 1: those
 * shares are informational (no automatic payouts — the AD template is empty by default).
 * One non-VOID invoice per partner and month (DB trigger). PAID / VOID are final.
 *
 * Platform revenue (owner decision 2026-12-10): only the PLATFORM's share of a PAID invoice counts, in the invoice's own
 * month (invoice.month, not the paid month) — `adPlatformShare` / `adFeesByMonth`.
 */
import { moneyToApi } from "@/lib/money";
import { writeAudit } from "../audit";
import { ApiError, notFound } from "../errors";
import { Prisma, type Db, type Role, type Tx } from "../db";
import { getSetting } from "../settings";
import { applyRounding } from "../settlement/rounding";
import { getProductSplitAt } from "../settlement/product-fee-splits";
import { invoiceCreateSchema, invoiceListQuery, invoicePaySchema, invoiceVoidSchema } from "./schemas";

type Actor = { id: string; role: Role };
const ZERO = BigInt(0);
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

type Invoice = Prisma.PartnerAdInvoiceGetPayload<{ include: { partner: { select: { name: true } } } }>;

export function serializeInvoice(i: Invoice, full = true) {
  return {
    id: i.id, partnerId: i.partnerId, partnerName: i.partner.name, month: i.month, amount: moneyToApi(i.amount), vatBp: i.vatBp, vatAmount: moneyToApi(i.vatAmount), total: moneyToApi(i.total),
    status: i.status, paidAt: i.paidAt?.toISOString() ?? null, paymentMethod: i.paymentMethod, memo: i.memo,
    ...(full
      ? { paymentRef: i.paymentRef, feeSplitVersionId: i.feeSplitVersionId, splitSnapshot: i.splitSnapshot, voidReason: i.voidReason, voidedBy: i.voidedBy, voidedAt: i.voidedAt?.toISOString() ?? null, confirmedBy: i.confirmedBy, createdBy: i.createdBy, createdAt: i.createdAt.toISOString() }
      : {}),
  };
}

const inc = { partner: { select: { name: true } } } as const;

/** POST /api/admin/partner-invoices {partnerId, month, amount, memo?} */
export async function createPartnerInvoice(db: Db, actor: Actor, body: unknown, ip?: string, now = new Date()) {
  const b = invoiceCreateSchema.parse(body);
  if (!(await db.partner.findUnique({ where: { id: b.partnerId }, select: { id: true } }))) throw new ApiError(404, "PARTNER_NOT_FOUND", "제휴 상점을 찾을 수 없습니다.");
  const id = await db.$transaction(
    async (tx) => {
      if (await tx.partnerAdInvoice.findFirst({ where: { partnerId: b.partnerId, month: b.month, status: { not: "VOID" } }, select: { id: true } }))
        throw new ApiError(409, "INVOICE_EXISTS", "이 달의 광고비가 이미 등록되어 있습니다 (취소 후 다시 등록하세요).");
      const vatBp = await getSetting(tx, "tax.vat.bp", now);
      const rounding = await getSetting(tx, "commerce.rounding", now);
      const vatAmount = applyRounding(b.amount * BigInt(vatBp), rounding);
      const v = await getProductSplitAt(tx, "PARTNER", b.partnerId, now);
      let splitSnapshot: Prisma.InputJsonValue | typeof Prisma.DbNull = Prisma.DbNull;
      if (v && v.rows.length) {
        let left = b.amount;
        const shares = v.rows.map((r) => {
          const want = r.mode === "PCT" ? applyRounding(b.amount * BigInt(r.valueBp ?? 0), rounding) : (r.amountWon ?? ZERO);
          const amt = want > left ? left : want;
          left -= amt;
          return { partyTypeId: r.partyTypeId, accountKind: r.accountKind, accountId: r.accountId, mode: r.mode, valueBp: r.valueBp, amountWon: moneyToApi(r.amountWon), amount: moneyToApi(amt) };
        });
        splitSnapshot = { versionId: v.id, version: v.version, shares, platformRemainder: moneyToApi(left) };
      }
      const inv = await tx.partnerAdInvoice.create({
        data: { partnerId: b.partnerId, month: b.month, amount: b.amount, vatBp, vatAmount, total: b.amount + vatAmount, feeSplitVersionId: v?.id ?? null, splitSnapshot, memo: b.memo ?? "", createdBy: actor.id },
      });
      await writeAudit(tx, { actor, action: "partnerInvoice.create", targetType: "partner_ad_invoice", targetId: inv.id, after: { partnerId: b.partnerId, month: b.month, amount: b.amount, vatAmount }, ip });
      return inv.id;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
  return serializeInvoice(await db.partnerAdInvoice.findUniqueOrThrow({ where: { id }, include: inc }));
}

/** POST /api/admin/partner-invoices/:id/pay {paidAt, method, reference?} — ISSUED → PAID */
export async function payPartnerInvoice(db: Db, actor: Actor, id: string, body: unknown, ip?: string, now = new Date()) {
  const b = invoicePaySchema.parse(body);
  const paidAt = new Date(b.paidAt);
  if (paidAt.getTime() > now.getTime() + FUTURE_TOLERANCE_MS) throw new ApiError(400, "PAID_AT_IN_FUTURE", "미래 시각은 입력할 수 없습니다.");
  await db.$transaction(async (tx) => {
    const i = await tx.partnerAdInvoice.findUnique({ where: { id }, select: { status: true } });
    if (!i) throw notFound();
    if (i.status !== "ISSUED") throw new ApiError(409, "INVOICE_NOT_ISSUED", "결제 대기 상태가 아닙니다.", { status: i.status });
    const u = await tx.partnerAdInvoice.updateMany({ where: { id, status: "ISSUED" }, data: { status: "PAID", paidAt, paymentMethod: b.method, paymentRef: b.reference ?? null, confirmedBy: actor.id } });
    if (u.count !== 1) throw new ApiError(409, "STATUS_CHANGED", "다른 사용자가 먼저 처리했습니다.");
    await writeAudit(tx, { actor, action: "partnerInvoice.pay", targetType: "partner_ad_invoice", targetId: id, after: { paidAt, method: b.method, reference: b.reference ?? null }, ip });
  });
  return serializeInvoice(await db.partnerAdInvoice.findUniqueOrThrow({ where: { id }, include: inc }));
}

/** POST /api/admin/partner-invoices/:id/void {reason} — ISSUED → VOID */
export async function voidPartnerInvoice(db: Db, actor: Actor, id: string, body: unknown, ip?: string, now = new Date()) {
  const b = invoiceVoidSchema.parse(body);
  await db.$transaction(async (tx) => {
    const i = await tx.partnerAdInvoice.findUnique({ where: { id }, select: { status: true } });
    if (!i) throw notFound();
    if (i.status !== "ISSUED") throw new ApiError(409, "INVOICE_NOT_ISSUED", "결제 대기 상태의 광고비만 취소할 수 있습니다.", { status: i.status });
    await tx.partnerAdInvoice.updateMany({ where: { id, status: "ISSUED" }, data: { status: "VOID", voidReason: b.reason, voidedBy: actor.id, voidedAt: now } });
    await writeAudit(tx, { actor, action: "partnerInvoice.void", targetType: "partner_ad_invoice", targetId: id, after: { reason: b.reason }, ip });
  });
  return serializeInvoice(await db.partnerAdInvoice.findUniqueOrThrow({ where: { id }, include: inc }));
}

/** GET /api/admin/partner-invoices?month&partnerId&status */
export async function listPartnerInvoices(db: Db, q: unknown) {
  const b = invoiceListQuery.parse(q);
  const rows = await db.partnerAdInvoice.findMany({ where: { month: b.month, partnerId: b.partnerId, status: b.status }, include: inc, orderBy: [{ month: "desc" }, { createdAt: "desc" }], take: 1000 });
  const live = rows.filter((r) => r.status !== "VOID");
  const sum = (f: (r: (typeof rows)[number]) => bigint, st?: string) => live.filter((r) => !st || r.status === st).reduce((a, r) => a + f(r), ZERO);
  return {
    items: rows.map((r) => serializeInvoice(r)),
    totals: { amount: moneyToApi(sum((r) => r.amount)), vat: moneyToApi(sum((r) => r.vatAmount)), paidAmount: moneyToApi(sum((r) => r.amount, "PAID")), issuedAmount: moneyToApi(sum((r) => r.amount, "ISSUED")) },
  };
}

// ───────────────────────────── platform revenue (owner decision 2026-12-10) ─────────────────────────────

/** split_snapshot of an invoice (amounts as API numbers) */
interface AdSplitSnapshot {
  shares?: { partyTypeId: string; accountId: string | null; amount: number }[];
  platformRemainder?: number;
}

/**
 * The platform's share of one ad invoice amount (공급가액, VAT excluded): no split snapshot → the whole amount;
 * otherwise the snapshot's platformRemainder + the rows of PLATFORM-resolver party types without an account.
 * Rows of other parties (e.g. a QR store) are not platform revenue, even while phase 1 pays them nothing.
 */
export function adPlatformShare(amount: bigint, snapshot: unknown, resolverOf: (partyTypeId: string) => string | undefined): bigint {
  const s = snapshot as AdSplitSnapshot | null | undefined;
  if (!s || typeof s !== "object" || s.platformRemainder === undefined) return amount;
  let share = BigInt(s.platformRemainder);
  for (const r of s.shares ?? []) if (!r.accountId && resolverOf(r.partyTypeId) === "PLATFORM") share += BigInt(r.amount);
  return share;
}

/**
 * PAID ad invoices of the months from..to, by INVOICE month: platform share (revenue), full amount and VAT.
 * Used by the month overview and the monthly summary so both show the same figure (also for closed months).
 */
export async function adFeesByMonth(db: Db | Tx, from: string, to: string) {
  const rows = await db.partnerAdInvoice.findMany({ where: { month: { gte: from, lte: to }, status: "PAID" }, select: { month: true, amount: true, vatAmount: true, splitSnapshot: true } });
  const out = new Map<string, { platformShare: bigint; amount: bigint; vat: bigint; count: number }>();
  if (!rows.length) return out;
  const resolvers = new Map((await db.partyType.findMany({ select: { id: true, resolver: true } })).map((p) => [p.id, p.resolver as string]));
  for (const r of rows) {
    const x = out.get(r.month) ?? { platformShare: ZERO, amount: ZERO, vat: ZERO, count: 0 };
    x.platformShare += adPlatformShare(r.amount, r.splitSnapshot, (id) => resolvers.get(id));
    x.amount += r.amount;
    x.vat += r.vatAmount;
    x.count += 1;
    out.set(r.month, x);
  }
  return out;
}
