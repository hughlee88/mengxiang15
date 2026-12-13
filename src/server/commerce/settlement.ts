/**
 * Commerce monthly settlement (HANDOFF 4장 6번: 판매자·여행사별 월 결산, 익월 payout.dueDay일 이전 지급, 환불·취소 반영).
 *
 * Basis (owner decision 2026-12-05): the settlement month is the KST month in which the order is FULFILLED (travel:
 * service done / shop: received by the customer), NOT the payment month. The platform keeps the customer's money from
 * payment until then; paid-but-unfulfilled orders are in no statement (overview: "결제 완료 · 이행 대기" with totals).
 *  - ORIGINAL rows get the month at fulfilment; ADJUSTMENT rows of a refund after fulfilment get the KST month of the
 *    refund. A month already closed → the next open month, so closed / paid records are never changed (a refund after
 *    a closed month = negative adjustment in the next open month). The month is written once (DB trigger).
 *  - refund before fulfilment (ends the order): full refund → no month on any row, never in a statement; partial /
 *    zero refund → ORIGINAL + ADJUSTMENT rows in the cancellation month, shown as net only (gross = retained amount,
 *    refunds = 0 for that order).
 *  - The admin store stats commerce section (stores/stats.ts) stays on the payment date (sales statistics) — a sale
 *    can therefore appear there in an earlier month than in the supplier statement.
 *
 * closeCommerceMonth(M) picks every row with month ≤ M not yet in a statement:
 *  - per supplier (seller user / agency) one statement: gross (payments) − refunds − deductions (other parties' fees +
 *    VAT) = net; payable = net + carryIn (negative balances of earlier CARRIED statements). payable > 0 → payout to the
 *    supplier (existing payouts table, party type of the remainder rows); otherwise CARRIED (negative carried forward).
 *  - other payees with an account (e.g. a QR store / interpreter row when its % > 0): one payout per (party type,
 *    account) when the unpaid total (fee + VAT) > 0; otherwise the rows wait for the next closing.
 *  - platform rows (no account), rows without a payee flagged UNRESOLVED_TO_PLATFORM and platform-sold products'
 *    remainders are retained (no payout; counted as platform revenue).
 * Reopen: only while no later month is closed; deletes the month's PENDING payouts and unpaid statements and rebuilds.
 * Payment: POST /api/admin/payouts/:id/pay (shared with real estate) — marks the statement PAID.
 *
 * 상품 공급자 (owner decision 2026-12-09): the same closing builds one shop_supplier_statements row per supplier from
 * the order_purchase_costs rows with month ≤ M not yet in a statement (fulfilment cost − returns; carry-in of earlier
 * negative CARRIED statements). payable > 0 → CONFIRMED (지급 대기; ADMIN marks it paid: POST
 * /api/admin/commerce/supplier-statements/:id/pay {paidAt, bankRef, memo?}, final); ≤ 0 → CARRIED. Reopen deletes the
 * unpaid ones like seller statements. 플랫폼 자체 재고 cost rows (no supplier) are in no statement (margin only).
 * Platform revenue = seller-item fees (platform rows of seller / agency orders, VAT separate) + platform-item margins
 * (platform share of PLATFORM orders − purchase cost; legacy orders without cost are flagged, not counted) (+ ad fees).
 */
import { moneyToApi } from "@/lib/money";
import { writeAudit } from "../audit";
import { ApiError, forbidden } from "../errors";
import { Prisma, type Db, type Role, type Tx } from "../db";
import type { AccountKind, SellerType } from "../db/generated/enums";
import { getSetting } from "../settings";
import { accountNames } from "../settlement/contract-settlement";
import { payeeBanks, supplierBankMemos, type PayeeBankView } from "../settlement/payee-bank";
import { assertMonth, kstMonthRange, payoutDueDate } from "../settlement/months";
import { can } from "../rbac/permissions";
import { z } from "zod";
import { closeSchema, monthQuery, summaryQuery } from "./schemas";
import { supplierPayee } from "./orders";
import { UNRESOLVED_TO_PLATFORM } from "./split";
import { platformShareOf, supplierStatementTotals } from "./purchase";
import { travelCommissionByMonth } from "../travel/bookings";
import { realEstateAdRevenueByMonth } from "../settlement/ad-fee";
import { adFeesByMonth } from "./partner-invoices";

type Actor = { id: string; role: Role };
const ZERO = BigInt(0);

const rowInclude = {
  partyType: { select: { code: true, nameKo: true, resolver: true, sort: true } },
  order: { select: { id: true, kind: true, sellerType: true, sellerId: true, paidAmount: true, fulfilledAt: true, unitCost: true } },
} satisfies Prisma.OrderSplitInclude;
type Row = Prisma.OrderSplitGetPayload<{ include: typeof rowInclude }>;

/** ADJUSTMENT row of a refund before fulfilment (the order was never fulfilled) — shown as net, not as a refund */
const preFulfilmentAdj = (r: Pick<Row, "kind" | "order">) => r.kind === "ADJUSTMENT" && r.order.fulfilledAt === null;

export interface StatementTotals {
  gross: bigint;
  refunds: bigint;
  deductions: Record<string, { code: string; nameKo: string; amount: bigint; vatAmount: bigint }>;
  deductionTotal: bigint;
  net: bigint;
  orderIds: string[];
  lateRows: number;
}

/**
 * Pure: statement figures of a set of rows (one supplier). gross − refunds − deductionTotal = net (asserted).
 * Refunds before fulfilment are netted into gross (net effect only); refunds after fulfilment are shown as refunds.
 */
export function statementTotals(rows: readonly Row[], month: string): StatementTotals {
  let gross = ZERO;
  let adj = ZERO;
  let net = ZERO;
  let deductionTotal = ZERO;
  const deductions: StatementTotals["deductions"] = {};
  for (const r of rows) {
    if (r.kind === "ORIGINAL" && r.isSupplierRemainder) gross += r.base;
    if (preFulfilmentAdj(r)) gross += r.amount + r.vatAmount;
    else if (r.kind === "ADJUSTMENT") adj += r.amount + r.vatAmount;
    if (r.isSupplierRemainder) net += r.amount;
    else {
      const d = deductions[r.partyTypeId] ?? { code: r.partyType.code, nameKo: r.partyType.nameKo, amount: ZERO, vatAmount: ZERO };
      d.amount += r.amount;
      d.vatAmount += r.vatAmount;
      deductions[r.partyTypeId] = d;
      deductionTotal += r.amount + r.vatAmount;
    }
  }
  const refunds = -adj;
  if (gross - refunds - deductionTotal !== net) throw new ApiError(500, "STATEMENT_MISMATCH", "정산 합계가 맞지 않습니다.");
  return { gross, refunds, deductions, deductionTotal, net, orderIds: [...new Set(rows.map((r) => r.orderId))], lateRows: rows.filter((r) => r.month !== month).length };
}

const deductionsJson = (d: StatementTotals["deductions"]) =>
  Object.fromEntries(Object.entries(d).map(([k, v]) => [k, { code: v.code, nameKo: v.nameKo, amount: moneyToApi(v.amount), vatAmount: moneyToApi(v.vatAmount) }]));

const supplierKey = (t: SellerType, id: string | null) => `${t}|${id ?? ""}`;

/** rows of month ≤ M not yet in a statement, of supplier (non-platform) orders */
async function openStatementRows(db: Db | Tx, month: string) {
  return db.orderSplit.findMany({ where: { month: { lte: month, not: null }, settlementId: null, order: { sellerType: { not: "PLATFORM" } } }, include: rowInclude, orderBy: [{ createdAt: "asc" }, { sort: "asc" }] });
}

async function carriedFor(db: Db | Tx, sellerType: SellerType, sellerId: string) {
  return db.sellerSettlement.findMany({ where: { sellerType, sellerId, status: "CARRIED", payableAmount: { lt: 0 }, carriedIntoId: null }, select: { id: true, payableAmount: true, month: true } });
}

// ───────────────────────────── 상품 공급자 statements ─────────────────────────────

const costRowInclude = { order: { select: { id: true, orderNo: true } } } satisfies Prisma.OrderPurchaseCostInclude;

/** supplier cost rows of month ≤ M not yet in a statement, grouped per supplier */
async function openSupplierRows(db: Db | Tx, month: string) {
  const rows = await db.orderPurchaseCost.findMany({ where: { month: { lte: month }, statementId: null, shopSupplierId: { not: null } }, include: costRowInclude, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const by = new Map<string, typeof rows>();
  for (const r of rows) by.set(r.shopSupplierId!, [...(by.get(r.shopSupplierId!) ?? []), r]);
  return by;
}

async function supplierCarried(db: Db | Tx, shopSupplierId: string) {
  return db.shopSupplierStatement.findMany({ where: { shopSupplierId, status: "CARRIED", payableAmount: { lt: 0 }, carriedIntoId: null }, select: { id: true, payableAmount: true } });
}

async function buildSupplierStatements(tx: Tx, closingId: string, month: string, dueDate: Date) {
  const ids: string[] = [];
  for (const [shopSupplierId, list] of await openSupplierRows(tx, month)) {
    const t = supplierStatementTotals(list);
    const carried = await supplierCarried(tx, shopSupplierId);
    const carryIn = carried.reduce((a, x) => a + x.payableAmount, ZERO);
    const payable = t.net + carryIn;
    const seq = ((await tx.shopSupplierStatement.aggregate({ where: { shopSupplierId, month }, _max: { seq: true } }))._max.seq ?? 0) + 1;
    const st = await tx.shopSupplierStatement.create({
      data: {
        shopSupplierId, month, seq, grossAmount: t.gross, returnAmount: t.returns, netAmount: t.net, carryIn, payableAmount: payable,
        orderCount: t.orderIds.length, returnCount: t.returnCount, status: payable > ZERO ? "CONFIRMED" : "CARRIED", dueDate, commerceClosingId: closingId,
      },
    });
    await tx.orderPurchaseCost.updateMany({ where: { id: { in: list.map((r) => r.id) } }, data: { statementId: st.id } });
    if (carried.length) await tx.shopSupplierStatement.updateMany({ where: { id: { in: carried.map((x) => x.id) } }, data: { carriedIntoId: st.id } });
    ids.push(st.id);
  }
  return ids;
}

type SupplierStatementRow = Prisma.ShopSupplierStatementGetPayload<{ include: { shopSupplier: { select: { name: true } } } }>;
function supplierStatementView(s: SupplierStatementRow) {
  return {
    id: s.id, shopSupplierId: s.shopSupplierId, supplierName: s.shopSupplier.name, month: s.month, seq: s.seq,
    gross: moneyToApi(s.grossAmount), returns: moneyToApi(s.returnAmount), net: moneyToApi(s.netAmount), carryIn: moneyToApi(s.carryIn), payable: moneyToApi(s.payableAmount),
    orderCount: s.orderCount, returnCount: s.returnCount, status: s.status, dueDate: s.dueDate.toISOString().slice(0, 10),
    paidAt: s.paidAt?.toISOString() ?? null, paidBy: s.paidBy, bankRef: s.bankRef, memo: s.payMemo, carriedIntoId: s.carriedIntoId,
  };
}

/** stored supplier statements of a closed month, or a PREVIEW of the open rows */
async function supplierStatementsOf(db: Db, month: string, closed: boolean) {
  if (closed)
    return (await db.shopSupplierStatement.findMany({ where: { month }, include: { shopSupplier: { select: { name: true } } }, orderBy: [{ shopSupplierId: "asc" }, { seq: "asc" }] })).map(supplierStatementView);
  const by = await openSupplierRows(db, month);
  const names = new Map((await db.shopSupplier.findMany({ where: { id: { in: [...by.keys()] } }, select: { id: true, name: true } })).map((x) => [x.id, x.name]));
  const out = [];
  for (const [shopSupplierId, list] of by) {
    const t = supplierStatementTotals(list);
    const carryIn = (await supplierCarried(db, shopSupplierId)).reduce((a, x) => a + x.payableAmount, ZERO);
    out.push({
      id: null, shopSupplierId, supplierName: names.get(shopSupplierId) ?? null, month, seq: null, gross: moneyToApi(t.gross), returns: moneyToApi(t.returns), net: moneyToApi(t.net),
      carryIn: moneyToApi(carryIn), payable: moneyToApi(t.net + carryIn), orderCount: t.orderIds.length, returnCount: t.returnCount, status: "PREVIEW", dueDate: null,
      paidAt: null, paidBy: null, bankRef: null, memo: null, carriedIntoId: null, lateRows: list.filter((r) => r.month !== month).length,
    });
  }
  return out.sort((a, b) => (a.supplierName ?? "").localeCompare(b.supplierName ?? ""));
}

const supplierPaySchema = z
  .object({ paidAt: z.iso.datetime({ offset: true }), bankRef: z.string().trim().min(1).max(100), memo: z.string().trim().max(500).optional() })
  .strict();

/**
 * POST /api/admin/commerce/supplier-statements/:id/pay {paidAt, bankRef, memo?} — ADMIN: 상품 공급자 statement
 * CONFIRMED → PAID (final; DB trigger). Mirrors POST /api/admin/payouts/:id/pay.
 */
export async function paySupplierStatement(db: Db, actor: Actor, id: string, body: unknown, ip?: string, now = new Date()) {
  if (!can(actor.role, "supplier:manage") || !can(actor.role, "orders:manage")) throw forbidden();
  const b = supplierPaySchema.parse(body);
  const paidAt = new Date(b.paidAt);
  if (paidAt.getTime() > now.getTime() + 5 * 60 * 1000) throw new ApiError(400, "PAID_AT_IN_FUTURE", "지급 시각은 미래일 수 없습니다.");
  await db.$transaction(async (tx) => {
    const st = await tx.shopSupplierStatement.findUnique({ where: { id } });
    if (!st) throw new ApiError(404, "NOT_FOUND", "정산서를 찾을 수 없습니다.");
    if (st.status === "PAID") throw new ApiError(409, "PAYOUT_ALREADY_PAID", "이미 지급 처리된 정산서입니다.", { paidAt: st.paidAt?.toISOString() ?? null });
    if (st.status !== "CONFIRMED") throw new ApiError(409, "STATEMENT_NOT_PAYABLE", "지급할 금액이 없는 정산서입니다 (다음 달로 이월).", { status: st.status });
    const u = await tx.shopSupplierStatement.updateMany({ where: { id, status: "CONFIRMED" }, data: { status: "PAID", paidAt, paidBy: actor.id, bankRef: b.bankRef, payMemo: b.memo ?? null } });
    if (u.count !== 1) throw new ApiError(409, "STATUS_CHANGED", "다른 사용자가 먼저 처리했습니다. 새로고침 후 다시 시도하세요.");
    await writeAudit(tx, { actor, action: "shop_supplier_statement.pay", targetType: "shop_supplier_statement", targetId: id, before: { status: st.status }, after: { status: "PAID", paidAt, bankRef: b.bankRef, memo: b.memo ?? null, payable: st.payableAmount }, ip });
  });
  return supplierStatementView(await db.shopSupplierStatement.findUniqueOrThrow({ where: { id }, include: { shopSupplier: { select: { name: true } } } }));
}

// ───────────────────────────── platform revenue ─────────────────────────────

export interface RevenueAcc {
  /** platform fee rows of seller / agency orders (VAT excluded — see platformVat) */
  sellerItemFees: bigint;
  /** platform share of PLATFORM orders with a known cost (or no cost concept: platform travel) */
  platformItemShare: bigint;
  /** Σ purchase cost rows (fulfilment − returns) */
  purchaseCost: bigint;
  /** PLATFORM shop orders without unit cost (legacy): platform share not counted as margin */
  costMissingShare: bigint;
  costMissingOrders: Set<string>;
}
export const newRevenueAcc = (): RevenueAcc => ({ sellerItemFees: ZERO, platformItemShare: ZERO, purchaseCost: ZERO, costMissingShare: ZERO, costMissingOrders: new Set() });

/** add one order_splits row to the revenue figures (pure) */
export function addRevenueRow(acc: RevenueAcc, r: Pick<Row, "accountId" | "isSupplierRemainder" | "amount" | "vatAmount" | "note" | "orderId"> & { resolver: string; order: Pick<Row["order"], "sellerType" | "kind" | "unitCost"> }) {
  if (r.order.sellerType !== "PLATFORM") {
    if (!r.isSupplierRemainder && !r.accountId && (r.resolver === "PLATFORM" || r.note === UNRESOLVED_TO_PLATFORM)) acc.sellerItemFees += r.amount;
    return;
  }
  const share = platformShareOf([{ accountId: r.accountId, isSupplierRemainder: r.isSupplierRemainder, amount: r.amount, vatAmount: r.vatAmount, note: r.note, resolver: r.resolver }]);
  if (r.order.kind === "SHOP" && r.order.unitCost === null) {
    acc.costMissingShare += share;
    acc.costMissingOrders.add(r.orderId);
  } else acc.platformItemShare += share;
}

export function revenueView(acc: RevenueAcc, adFees = ZERO, travelCommission = ZERO, travelBookings = 0, realEstateAd: { platform: bigint; count: number } | null = null) {
  const reAd = realEstateAd?.platform ?? ZERO;
  const margin = acc.platformItemShare - acc.purchaseCost;
  return {
    sellerItemFees: moneyToApi(acc.sellerItemFees),
    platformItemShare: moneyToApi(acc.platformItemShare),
    purchaseCost: moneyToApi(acc.purchaseCost),
    /** 매입 상품 매출이익 (may be negative) */
    platformItemMargin: moneyToApi(margin),
    /** 플랫폼 수익 = seller-item fees + platform-item margins (+ agency travel commission + ad fees when given) */
    total: moneyToApi(acc.sellerItemFees + margin + travelCommission + adFees + reAd),
    adFees: moneyToApi(adFees),
    /** 여행사 예약(travel_bookings) 플랫폼 수수료, VAT excluded (travel/bookings.ts travelCommissionByMonth) */
    travelCommission: moneyToApi(travelCommission),
    travelBookings,
    /** 부동산 광고 수익 (2026-12-12): platform share of FULLY PAID broker ad fees by the month they became fully paid, VAT excluded (settlement/ad-fee.ts) */
    realEstateAd: moneyToApi(reAd),
    realEstateAdContracts: realEstateAd?.count ?? 0,
    costMissing: { orders: acc.costMissingOrders.size, platformShare: moneyToApi(acc.costMissingShare) },
  };
}

/** POST /api/admin/commerce/settlement/close {month, reopen?} */
export async function closeCommerceMonth(db: Db, actor: Actor, body: unknown, ip?: string, now = new Date()) {
  const b = closeSchema.parse(body);
  const month = assertMonth(b.month);
  const { end } = kstMonthRange(month);
  if (now.getTime() < end.getTime()) throw new ApiError(409, "MONTH_NOT_ENDED", "끝나지 않은 달은 결산할 수 없습니다.", { month, endsAt: end.toISOString() });
  const dueDay = await getSetting(db, "payout.dueDay", now);
  const due = payoutDueDate(month, dueDay);
  const dueDate = new Date(`${due.date}T00:00:00.000Z`);

  const res = await db.$transaction(
    async (tx) => {
      const closing = await tx.commerceClosing.findUnique({ where: { month } });
      if (closing && !b.reopen) throw new ApiError(409, "MONTH_ALREADY_CLOSED", "이미 결산한 달입니다. 다시 결산하려면 reopen을 지정하세요.", { month, closedAt: closing.closedAt.toISOString() });
      if (b.reopen && !closing) throw new ApiError(409, "MONTH_NOT_CLOSED", "결산하지 않은 달입니다.");
      let removedPayouts = 0;
      let removedStatements = 0;
      let removedSupplierStatements = 0;
      if (closing) {
        const later = await tx.commerceClosing.findFirst({ where: { month: { gt: month } }, select: { month: true } });
        if (later) throw new ApiError(409, "LATER_MONTH_CLOSED", "이후 달이 이미 결산되어 다시 결산할 수 없습니다. 차액은 다음 결산에 반영됩니다.", { laterMonth: later.month });
        const pending = (await tx.payout.findMany({ where: { commerceClosingId: closing.id, status: "PENDING" }, select: { id: true } })).map((p) => p.id);
        const stmts = (await tx.sellerSettlement.findMany({ where: { commerceClosingId: closing.id, status: { not: "PAID" } }, select: { id: true } })).map((s) => s.id);
        if (pending.length) await tx.orderSplit.updateMany({ where: { payoutId: { in: pending } }, data: { payoutId: null } });
        if (stmts.length) {
          await tx.orderSplit.updateMany({ where: { settlementId: { in: stmts } }, data: { settlementId: null } });
          await tx.order.updateMany({ where: { settlementId: { in: stmts } }, data: { settlementId: null } });
          await tx.sellerSettlement.updateMany({ where: { carriedIntoId: { in: stmts } }, data: { carriedIntoId: null } });
          removedStatements = (await tx.sellerSettlement.deleteMany({ where: { id: { in: stmts } } })).count;
        }
        if (pending.length) removedPayouts = (await tx.payout.deleteMany({ where: { id: { in: pending } } })).count;
        // 상품 공급자 statements not yet paid are rebuilt too
        const sup = (await tx.shopSupplierStatement.findMany({ where: { commerceClosingId: closing.id, status: { not: "PAID" } }, select: { id: true } })).map((x) => x.id);
        if (sup.length) {
          await tx.orderPurchaseCost.updateMany({ where: { statementId: { in: sup } }, data: { statementId: null } });
          await tx.shopSupplierStatement.updateMany({ where: { carriedIntoId: { in: sup } }, data: { carriedIntoId: null } });
          removedSupplierStatements = (await tx.shopSupplierStatement.deleteMany({ where: { id: { in: sup } } })).count;
        }
      }
      const c = closing
        ? await tx.commerceClosing.update({ where: { id: closing.id }, data: { reopenCount: { increment: 1 }, lastReopenAt: now, closedAt: now, closedBy: actor.id } })
        : await tx.commerceClosing.create({ data: { month, closedAt: now, closedBy: actor.id } });

      const nextSeq = async (partyTypeId: string, accountKind: AccountKind, accountId: string) =>
        ((await tx.payout.aggregate({ where: { partyTypeId, accountKind, accountId, month }, _max: { seq: true } }))._max.seq ?? 0) + 1;

      // supplier statements
      const rows = await openStatementRows(tx, month);
      const bySupplier = new Map<string, Row[]>();
      for (const r of rows) {
        const k = supplierKey(r.order.sellerType, r.order.sellerId);
        bySupplier.set(k, [...(bySupplier.get(k) ?? []), r]);
      }
      const statements: string[] = [];
      for (const list of bySupplier.values()) {
        const { sellerType, sellerId } = list[0]!.order;
        if (!sellerId) continue;
        const t = statementTotals(list, month);
        const carried = await carriedFor(tx, sellerType, sellerId);
        const carryIn = carried.reduce((a, s) => a + s.payableAmount, ZERO);
        const payable = t.net + carryIn;
        const seq = ((await tx.sellerSettlement.aggregate({ where: { sellerType, sellerId, month }, _max: { seq: true } }))._max.seq ?? 0) + 1;
        const remRows = list.filter((r) => r.isSupplierRemainder);
        const payee = supplierPayee(sellerType, sellerId);
        let payoutId: string | null = null;
        if (payable > ZERO && payee.accountKind && payee.accountId) {
          const partyTypeId = remRows[0]?.partyTypeId ?? list[0]!.partyTypeId;
          const p = await tx.payout.create({
            data: { partyTypeId, accountKind: payee.accountKind, accountId: payee.accountId, month, seq: await nextSeq(partyTypeId, payee.accountKind, payee.accountId), commerceClosingId: c.id, total: payable, dueDate, status: "PENDING" },
          });
          payoutId = p.id;
        }
        const s = await tx.sellerSettlement.create({
          data: {
            sellerType, sellerId, month, seq, grossAmount: t.gross, refundAmount: t.refunds, deductions: deductionsJson(t.deductions) as Prisma.InputJsonValue,
            deductionTotal: t.deductionTotal, netAmount: t.net, carryIn, payableAmount: payable, orderCount: t.orderIds.length,
            status: payoutId ? "CONFIRMED" : "CARRIED", payoutId, commerceClosingId: c.id,
          },
        });
        await tx.orderSplit.updateMany({ where: { id: { in: list.map((r) => r.id) } }, data: { settlementId: s.id } });
        if (payoutId) await tx.orderSplit.updateMany({ where: { id: { in: remRows.map((r) => r.id) } }, data: { payoutId } });
        if (carried.length) await tx.sellerSettlement.updateMany({ where: { id: { in: carried.map((x) => x.id) } }, data: { carriedIntoId: s.id } });
        await tx.order.updateMany({ where: { id: { in: t.orderIds }, settlementId: null, settleMonth: { lte: month } }, data: { settlementId: s.id } });
        statements.push(s.id);
      }
      // carried negatives of suppliers without rows this month stay carried (nothing to absorb them yet)

      // other payees with an account (not the supplier remainder)
      const other = await tx.orderSplit.findMany({
        where: { month: { lte: month, not: null }, payoutId: null, isSupplierRemainder: false, accountKind: { not: null }, accountId: { not: null } },
        select: { id: true, partyTypeId: true, accountKind: true, accountId: true, amount: true, vatAmount: true },
      });
      const groups = new Map<string, typeof other>();
      for (const r of other) {
        const k = `${r.partyTypeId}|${r.accountKind}|${r.accountId}`;
        groups.set(k, [...(groups.get(k) ?? []), r]);
      }
      const otherPayouts: string[] = [];
      for (const list of groups.values()) {
        const total = list.reduce((a, r) => a + r.amount + r.vatAmount, ZERO);
        if (total <= ZERO) continue;
        const f = list[0]!;
        const p = await tx.payout.create({
          data: { partyTypeId: f.partyTypeId, accountKind: f.accountKind!, accountId: f.accountId!, month, seq: await nextSeq(f.partyTypeId, f.accountKind!, f.accountId!), commerceClosingId: c.id, total, dueDate, status: "PENDING" },
        });
        await tx.orderSplit.updateMany({ where: { id: { in: list.map((r) => r.id) }, payoutId: null }, data: { payoutId: p.id } });
        otherPayouts.push(p.id);
      }
      // 상품 공급자 statements (purchase cost rows month ≤ M, not yet in a statement)
      const supplierStatements = await buildSupplierStatements(tx, c.id, month, dueDate);
      await writeAudit(tx, {
        actor, action: closing ? "commerce.month.reopen" : "commerce.month.close", targetType: "commerce_closing", targetId: c.id,
        after: { month, statements: statements.length, supplierStatements: supplierStatements.length, otherPayouts: otherPayouts.length, removedPayouts, removedStatements, removedSupplierStatements, dueDate: due.date }, ip,
      });
      return { removedPayouts, removedStatements };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
  return { ...(await commerceMonthOverview(db, { month }, now)), removedPayouts: res.removedPayouts, removedStatements: res.removedStatements, dueDateWeekend: due.weekend, dueDateNote: due.note };
}

const payoutSelect = { id: true, partyTypeId: true, accountKind: true, accountId: true, month: true, seq: true, total: true, dueDate: true, status: true, paidAt: true, paidBy: true, bankRef: true, memo: true, partyType: { select: { code: true, nameKo: true } } } satisfies Prisma.PayoutSelect;
type PayoutRow = Prisma.PayoutGetPayload<{ select: typeof payoutSelect }>;
type Banks = Map<string, PayeeBankView>;
const bankOf = (banks: Banks, kind: string | null, id: string | null): PayeeBankView => (kind && id ? (banks.get(`${kind}:${id}`) ?? { status: "MISSING" }) : { status: "MISSING" });

function payoutView(p: PayoutRow, names: Map<string, string>, banks: Banks = new Map()) {
  return {
    id: p.id, partyTypeId: p.partyTypeId, partyCode: p.partyType.code, partyName: p.partyType.nameKo, accountKind: p.accountKind, accountId: p.accountId,
    accountName: names.get(`${p.accountKind}:${p.accountId}`) ?? null, bank: bankOf(banks, p.accountKind, p.accountId), month: p.month, seq: p.seq, total: moneyToApi(p.total), dueDate: p.dueDate.toISOString().slice(0, 10),
    status: p.status, paidAt: p.paidAt?.toISOString() ?? null, paidBy: p.paidBy, bankRef: p.bankRef, memo: p.memo,
  };
}

type StatementRow = Prisma.SellerSettlementGetPayload<{ include: { payout: { select: typeof payoutSelect } } }>;
function statementView(s: StatementRow, names: Map<string, string>, banks: Banks = new Map()) {
  const payee = supplierPayee(s.sellerType, s.sellerId);
  return {
    id: s.id, sellerType: s.sellerType, sellerId: s.sellerId, sellerName: names.get(`${payee.accountKind}:${payee.accountId}`) ?? null, bank: bankOf(banks, payee.accountKind, payee.accountId), month: s.month, seq: s.seq,
    gross: moneyToApi(s.grossAmount), refunds: moneyToApi(s.refundAmount), deductions: s.deductions, deductionTotal: moneyToApi(s.deductionTotal), net: moneyToApi(s.netAmount),
    carryIn: moneyToApi(s.carryIn), payable: moneyToApi(s.payableAmount), orderCount: s.orderCount, status: s.status, carriedIntoId: s.carriedIntoId,
    payout: s.payout ? payoutView(s.payout, names, banks) : null,
  };
}

/**
 * "결제 완료 · 이행 대기": orders paid by the end of `month` that are still PAID now (not fulfilled, not cancelled). They
 * are in no statement yet — the platform holds the money until fulfilment (then: the fulfilment month's statement).
 */
export async function awaitingFulfilment(db: Db | Tx, month: string, now = new Date()) {
  const { end } = kstMonthRange(month);
  const orders = await db.order.findMany({
    where: { status: "PAID", paidAt: { not: null, lt: end } },
    select: { id: true, orderNo: true, kind: true, category: true, sellerType: true, sellerId: true, paidAt: true, paidAmount: true, serviceDate: true },
    orderBy: [{ paidAt: "asc" }, { orderNo: "asc" }],
  });
  const names = await accountNames(db, orders.map((o) => supplierPayee(o.sellerType, o.sellerId)));
  const nameOf = (t: SellerType, id: string | null) => {
    const p = supplierPayee(t, id);
    return p.accountId ? (names.get(`${p.accountKind}:${p.accountId}`) ?? null) : "플랫폼 직접 판매";
  };
  const by = new Map<string, { sellerType: SellerType; sellerId: string | null; orderCount: number; paidTotal: bigint }>();
  for (const o of orders) {
    const k = supplierKey(o.sellerType, o.sellerId);
    const x = by.get(k) ?? { sellerType: o.sellerType, sellerId: o.sellerId, orderCount: 0, paidTotal: ZERO };
    x.orderCount += 1;
    x.paidTotal += o.paidAmount ?? ZERO;
    by.set(k, x);
  }
  return {
    label: "결제 완료 · 이행 대기",
    asOf: now.toISOString(),
    note: "이 달 말까지 결제가 확인됐고 지금도 이행(쇼핑: 고객 수령 / 여행: 이용 완료) 전인 주문입니다. 어느 정산서에도 들어가지 않으며, 이행된 달(한국 시간)의 정산에 들어갑니다. 그때까지 대금은 플랫폼이 보관합니다. 이행 전 전액 환불되면 정산에 나타나지 않습니다.",
    orderCount: orders.length,
    paidTotal: moneyToApi(orders.reduce((a, o) => a + (o.paidAmount ?? ZERO), ZERO)),
    bySupplier: [...by.values()].map((x) => ({ sellerType: x.sellerType, sellerId: x.sellerId, sellerName: nameOf(x.sellerType, x.sellerId), orderCount: x.orderCount, paidTotal: moneyToApi(x.paidTotal) })),
    orders: orders.map((o) => ({
      id: o.id, orderNo: o.orderNo, kind: o.kind, category: o.category, sellerType: o.sellerType, sellerId: o.sellerId, sellerName: nameOf(o.sellerType, o.sellerId),
      paidAt: o.paidAt!.toISOString(), paidAmount: moneyToApi(o.paidAmount), serviceDate: o.serviceDate ? o.serviceDate.toISOString().slice(0, 10) : null,
    })),
  };
}

/**
 * GET /api/admin/commerce/settlement?month=YYYY-MM — closing, statements (stored, or a live preview while open), payouts,
 * and the paid-but-unfulfilled orders (awaitingFulfilment, not in any statement).
 */
export async function commerceMonthOverview(db: Db, q: unknown, now = new Date()) {
  const month = assertMonth(monthQuery.parse(q).month);
  const closing = await db.commerceClosing.findUnique({ where: { month } });
  const [stmts, payouts] = closing
    ? await Promise.all([
        db.sellerSettlement.findMany({ where: { month }, include: { payout: { select: payoutSelect } }, orderBy: [{ sellerType: "asc" }, { sellerId: "asc" }, { seq: "asc" }] }),
        db.payout.findMany({ where: { commerceClosingId: { not: null }, month }, select: payoutSelect, orderBy: [{ partyType: { sort: "asc" } }, { accountKind: "asc" }, { accountId: "asc" }, { seq: "asc" }] }),
      ])
    : [[], []];
  let preview: unknown[] = [];
  if (!closing) {
    const rows = await openStatementRows(db, month);
    const by = new Map<string, Row[]>();
    for (const r of rows) by.set(supplierKey(r.order.sellerType, r.order.sellerId), [...(by.get(supplierKey(r.order.sellerType, r.order.sellerId)) ?? []), r]);
    const payees = [...by.values()].map((l) => supplierPayee(l[0]!.order.sellerType, l[0]!.order.sellerId));
    const names = await accountNames(db, payees);
    const banks = await payeeBanks(db, payees);
    preview = await Promise.all(
      [...by.values()].map(async (list) => {
        const { sellerType, sellerId } = list[0]!.order;
        const t = statementTotals(list, month);
        const carryIn = (await carriedFor(db, sellerType, sellerId!)).reduce((a, s) => a + s.payableAmount, ZERO);
        const payee = supplierPayee(sellerType, sellerId);
        return {
          sellerType, sellerId, sellerName: names.get(`${payee.accountKind}:${payee.accountId}`) ?? null, bank: bankOf(banks, payee.accountKind, payee.accountId), month, gross: moneyToApi(t.gross), refunds: moneyToApi(t.refunds),
          deductions: deductionsJson(t.deductions), deductionTotal: moneyToApi(t.deductionTotal), net: moneyToApi(t.net), carryIn: moneyToApi(carryIn), payable: moneyToApi(t.net + carryIn),
          orderCount: t.orderIds.length, lateRows: t.lateRows, status: "PREVIEW",
        };
      }),
    );
  }
  const names = await accountNames(db, [...payouts, ...stmts.map((s) => supplierPayee(s.sellerType, s.sellerId))]);
  const banks = await payeeBanks(db, [...payouts, ...stmts.map((s) => supplierPayee(s.sellerType, s.sellerId))]);
  const sum = (st?: string) => payouts.filter((p) => !st || p.status === st).reduce((a, p) => a + p.total, ZERO);
  const supplierRows = await supplierStatementsOf(db, month, !!closing);
  const memos = await supplierBankMemos(db, supplierRows.map((x) => x.shopSupplierId));
  /** bankMemoMasked: the supplier's settlement-account memo, digits masked except the last 4 (null = 계좌 미등록) */
  const supplierStatements = supplierRows.map((x) => ({ ...x, bankMemoMasked: memos.get(x.shopSupplierId) ?? null }));
  const payoutDueDay = await getSetting(db, "payout.dueDay", now);
  // platform revenue of the month (settlement month basis): seller-item fees + platform-item margins + ad fees (platform share)
  const acc = newRevenueAcc();
  const monthRows = await db.orderSplit.findMany({ where: { month }, include: rowInclude });
  for (const r of monthRows) addRevenueRow(acc, { ...r, resolver: r.partyType.resolver });
  acc.purchaseCost = (await db.orderPurchaseCost.aggregate({ where: { month }, _sum: { amount: true } }))._sum.amount ?? ZERO;
  // ad fees: platform share of PAID invoices of this invoice month (adFeesByMonth — same figure as the summary)
  const ads = (await adFeesByMonth(db, month, month)).get(month);
  const travel = (await travelCommissionByMonth(db, month, month)).get(month);
  const reAd = (await realEstateAdRevenueByMonth(db, month, month)).get(month) ?? null;
  return {
    month,
    closing: closing ? { id: closing.id, month: closing.month, closedAt: closing.closedAt.toISOString(), closedBy: closing.closedBy, reopenCount: closing.reopenCount, lastReopenAt: closing.lastReopenAt?.toISOString() ?? null } : null,
    statements: closing ? stmts.map((s) => statementView(s, names, banks)) : preview,
    payouts: payouts.map((p) => payoutView(p, names, banks)),
    totals: { all: moneyToApi(sum()), pending: moneyToApi(sum("PENDING")), paid: moneyToApi(sum("PAID")) },
    /** payout due day (setting payout.dueDay): sellers and 상품 공급자 are paid by this day of the next month */
    payoutDueDay,
    /** 상품 공급자 statements (stored once closed, else PREVIEW) */
    supplierStatements,
    supplierTotals: {
      payable: moneyToApi(supplierStatements.reduce((a, x) => a + BigInt(x.payable > 0 ? x.payable : 0), ZERO)),
      paid: moneyToApi(supplierStatements.filter((x) => x.status === "PAID").reduce((a, x) => a + BigInt(x.payable), ZERO)),
    },
    /**
     * 지급 대상 합계 (owner decision 2026-12-10): 판매자·당사자 payouts + 상품 공급자 statements of the closed month.
     * Supplier statements: CONFIRMED = pending, PAID = paid (CARRIED / ≤ 0 are not payable). While the month is open
     * nothing is payable yet → `preview` holds the positive payables of the preview statements instead.
     */
    payTotals: payTotalsOf(payouts, supplierStatements, closing ? null : (preview as { payable: number }[])),
    revenue: revenueView(acc, ads?.platformShare ?? ZERO, travel?.commission ?? ZERO, travel?.count ?? 0, reAd),
    /** PAID ad invoices of this invoice month: full amount (공급가액) vs the platform share counted as revenue */
    ads: { invoices: ads?.count ?? 0, amount: moneyToApi(ads?.amount ?? ZERO), platformShare: moneyToApi(ads?.platformShare ?? ZERO), vat: moneyToApi(ads?.vat ?? ZERO) },
    awaitingFulfilment: await awaitingFulfilment(db, month, now),
  };
}

/** 지급 대상 합계 = seller / party payouts + supplier statements (pure; see commerceMonthOverview.payTotals) */
export function payTotalsOf(
  payouts: { status: string; total: bigint }[],
  supplierStatements: { status: string; payable: number }[],
  sellerPreview: { payable: number }[] | null,
) {
  const po = (st?: string) => payouts.filter((p) => !st || p.status === st).reduce((a, p) => a + p.total, ZERO);
  const sup = (st: string) => supplierStatements.filter((x) => x.status === st).reduce((a, x) => a + BigInt(x.payable), ZERO);
  const positive = (l: { payable: number }[]) => l.reduce((a, x) => a + BigInt(x.payable > 0 ? x.payable : 0), ZERO);
  const sellers = { all: po(), pending: po("PENDING"), paid: po("PAID") };
  const suppliers = { pending: sup("CONFIRMED"), paid: sup("PAID") };
  const supAll = suppliers.pending + suppliers.paid;
  return {
    all: moneyToApi(sellers.all + supAll),
    pending: moneyToApi(sellers.pending + suppliers.pending),
    paid: moneyToApi(sellers.paid + suppliers.paid),
    /** 판매자·당사자 (seller / agency statements' payouts + other parties' payouts) */
    sellers: { all: moneyToApi(sellers.all), pending: moneyToApi(sellers.pending), paid: moneyToApi(sellers.paid) },
    /** 상품 공급자 (매입 대금 statements) */
    suppliers: { all: moneyToApi(supAll), pending: moneyToApi(suppliers.pending), paid: moneyToApi(suppliers.paid) },
    preview: sellerPreview
      ? { sellers: moneyToApi(positive(sellerPreview)), suppliers: moneyToApi(positive(supplierStatements.filter((x) => x.status === "PREVIEW"))) }
      : null,
  };
}

/**
 * GET /api/admin/commerce/settlement/summary?groupBy=month|supplier&from=YYYY-MM&to=YYYY-MM — by settlement month of the
 * rows (= fulfilment month; paid-but-unfulfilled orders are not included): gross, refunds, fees per party (+VAT),
 * supplier net, platform revenue (platform-resolver fees + platform-sold remainders), ad fees (platform share of the
 * PAID partner invoices whose invoice month is that month, month grouping only). Refunds before fulfilment are netted into gross, as in the statements.
 */
export async function commerceSummary(db: Db, actor: Actor, q: unknown) {
  if (!can(actor.role, "orders:manage")) throw forbidden();
  const b = summaryQuery.parse(q);
  if (b.from > b.to) throw new ApiError(400, "BAD_PERIOD", "기간이 올바르지 않습니다.");
  const rows = await db.orderSplit.findMany({ where: { month: { gte: b.from, lte: b.to } }, include: rowInclude });
  const ads = b.groupBy === "month" ? await adFeesByMonth(db, b.from, b.to) : new Map<string, { platformShare: bigint; amount: bigint; vat: bigint; count: number }>();
  type G = { key: string; sellerType?: string; sellerId?: string | null; gross: bigint; refunds: bigint; fees: Record<string, { code: string; nameKo: string; amount: bigint; vatAmount: bigint }>; supplierNet: bigint; platformRevenue: bigint; platformVat: bigint; adFees: bigint; adGross: bigint; adVat: bigint; orders: Set<string>; rev: RevenueAcc };
  const groups = new Map<string, G>();
  const travel = b.groupBy === "month" ? await travelCommissionByMonth(db, b.from, b.to) : new Map<string, { commission: bigint; vat: bigint; count: number }>();
  const reAds = b.groupBy === "month" ? await realEstateAdRevenueByMonth(db, b.from, b.to) : new Map<string, { platform: bigint; count: number }>();
  const g = (key: string, extra: Partial<G> = {}) => {
    const x = groups.get(key) ?? { key, gross: ZERO, refunds: ZERO, fees: {}, supplierNet: ZERO, platformRevenue: ZERO, platformVat: ZERO, adFees: ZERO, adGross: ZERO, adVat: ZERO, orders: new Set<string>(), rev: newRevenueAcc(), ...extra };
    groups.set(key, x);
    return x;
  };
  for (const r of rows) {
    const x = b.groupBy === "month" ? g(r.month!) : g(supplierKey(r.order.sellerType, r.order.sellerId), { sellerType: r.order.sellerType, sellerId: r.order.sellerId });
    x.orders.add(r.orderId);
    addRevenueRow(x.rev, { ...r, resolver: r.partyType.resolver });
    if (r.kind === "ORIGINAL" && r.isSupplierRemainder) x.gross += r.base;
    if (preFulfilmentAdj(r)) x.gross += r.amount + r.vatAmount;
    else if (r.kind === "ADJUSTMENT") x.refunds -= r.amount + r.vatAmount;
    const platformSold = r.order.sellerType === "PLATFORM";
    if (r.isSupplierRemainder) {
      if (platformSold) x.platformRevenue += r.amount;
      else x.supplierNet += r.amount;
    } else {
      const f = x.fees[r.partyTypeId] ?? { code: r.partyType.code, nameKo: r.partyType.nameKo, amount: ZERO, vatAmount: ZERO };
      f.amount += r.amount;
      f.vatAmount += r.vatAmount;
      x.fees[r.partyTypeId] = f;
      if (!r.accountId && (r.partyType.resolver === "PLATFORM" || r.note === UNRESOLVED_TO_PLATFORM)) {
        x.platformRevenue += r.amount;
        // platform-sold items: that "VAT" is already inside the item margin (platformShareOf) — don't show it twice
        if (!platformSold) x.platformVat += r.vatAmount;
      }
    }
  }
  for (const [month] of travel) g(month); // a month with only agency bookings still gets a row
  for (const [month] of reAds) g(month); // … or only real-estate ad fees
  for (const [month, a] of ads) {
    const x = g(month);
    x.adFees += a.platformShare;
    x.adGross += a.amount;
    x.adVat += a.vat;
  }
  // purchase cost rows (플랫폼 매입 상품) of the period: by month, or by supplier = the PLATFORM group
  const costs = await db.orderPurchaseCost.findMany({ where: { month: { gte: b.from, lte: b.to } }, select: { month: true, amount: true } });
  for (const c of costs) g(b.groupBy === "month" ? c.month : supplierKey("PLATFORM", null), b.groupBy === "month" ? {} : { sellerType: "PLATFORM", sellerId: null }).rev.purchaseCost += c.amount;
  const names = b.groupBy === "supplier" ? await accountNames(db, [...groups.values()].map((x) => supplierPayee(x.sellerType as SellerType, x.sellerId ?? null))) : new Map<string, string>();
  const list = [...groups.values()].sort((a, c) => a.key.localeCompare(c.key));
  return {
    groupBy: b.groupBy,
    period: { from: b.from, to: b.to },
    rows: list.map((x) => {
      const payee = x.sellerType ? supplierPayee(x.sellerType as SellerType, x.sellerId ?? null) : null;
      return {
        key: x.key,
        ...(b.groupBy === "supplier" ? { sellerType: x.sellerType, sellerId: x.sellerId ?? null, sellerName: payee?.accountId ? (names.get(`${payee.accountKind}:${payee.accountId}`) ?? null) : "플랫폼 직접 판매" } : {}),
        orderCount: x.orders.size,
        gross: moneyToApi(x.gross),
        refunds: moneyToApi(x.refunds),
        net: moneyToApi(x.gross - x.refunds),
        fees: Object.entries(x.fees).map(([partyTypeId, f]) => ({ partyTypeId, code: f.code, nameKo: f.nameKo, amount: moneyToApi(f.amount), vatAmount: moneyToApi(f.vatAmount) })),
        supplierNet: moneyToApi(x.supplierNet),
        platformRevenue: moneyToApi(x.platformRevenue),
        platformVat: moneyToApi(x.platformVat),
        /** seller-item fees + platform-item margins (purchase cost deducted; legacy no-cost orders flagged) */
        revenue: b.groupBy === "month"
          ? revenueView(x.rev, x.adFees, travel.get(x.key)?.commission ?? ZERO, travel.get(x.key)?.count ?? 0, reAds.get(x.key) ?? null)
          : revenueView(x.rev),
        /** adFees = platform share of PAID ad invoices of the month (invoice month); adGross = their full amount; adVat = their VAT */
        ...(b.groupBy === "month" ? { adFees: moneyToApi(x.adFees), adGross: moneyToApi(x.adGross), adVat: moneyToApi(x.adVat) } : {}),
      };
    }),
  };
}
