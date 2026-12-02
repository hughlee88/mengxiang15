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
 */
import { moneyToApi } from "@/lib/money";
import { writeAudit } from "../audit";
import { ApiError, forbidden } from "../errors";
import { Prisma, type Db, type Role, type Tx } from "../db";
import type { AccountKind, SellerType } from "../db/generated/enums";
import { getSetting } from "../settings";
import { accountNames } from "../settlement/contract-settlement";
import { assertMonth, kstMonthRange, payoutDueDate } from "../settlement/months";
import { can } from "../rbac/permissions";
import { closeSchema, monthQuery, summaryQuery } from "./schemas";
import { supplierPayee } from "./orders";
import { UNRESOLVED_TO_PLATFORM } from "./split";

type Actor = { id: string; role: Role };
const ZERO = BigInt(0);

const rowInclude = {
  partyType: { select: { code: true, nameKo: true, resolver: true, sort: true } },
  order: { select: { id: true, sellerType: true, sellerId: true, paidAmount: true, fulfilledAt: true } },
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
      await writeAudit(tx, {
        actor, action: closing ? "commerce.month.reopen" : "commerce.month.close", targetType: "commerce_closing", targetId: c.id,
        after: { month, statements: statements.length, otherPayouts: otherPayouts.length, removedPayouts, removedStatements, dueDate: due.date }, ip,
      });
      return { removedPayouts, removedStatements };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
  return { ...(await commerceMonthOverview(db, { month }, now)), removedPayouts: res.removedPayouts, removedStatements: res.removedStatements, dueDateWeekend: due.weekend, dueDateNote: due.note };
}

const payoutSelect = { id: true, partyTypeId: true, accountKind: true, accountId: true, month: true, seq: true, total: true, dueDate: true, status: true, paidAt: true, paidBy: true, bankRef: true, memo: true, partyType: { select: { code: true, nameKo: true } } } satisfies Prisma.PayoutSelect;
type PayoutRow = Prisma.PayoutGetPayload<{ select: typeof payoutSelect }>;
function payoutView(p: PayoutRow, names: Map<string, string>) {
  return {
    id: p.id, partyTypeId: p.partyTypeId, partyCode: p.partyType.code, partyName: p.partyType.nameKo, accountKind: p.accountKind, accountId: p.accountId,
    accountName: names.get(`${p.accountKind}:${p.accountId}`) ?? null, month: p.month, seq: p.seq, total: moneyToApi(p.total), dueDate: p.dueDate.toISOString().slice(0, 10),
    status: p.status, paidAt: p.paidAt?.toISOString() ?? null, paidBy: p.paidBy, bankRef: p.bankRef, memo: p.memo,
  };
}

type StatementRow = Prisma.SellerSettlementGetPayload<{ include: { payout: { select: typeof payoutSelect } } }>;
function statementView(s: StatementRow, names: Map<string, string>) {
  const payee = supplierPayee(s.sellerType, s.sellerId);
  return {
    id: s.id, sellerType: s.sellerType, sellerId: s.sellerId, sellerName: names.get(`${payee.accountKind}:${payee.accountId}`) ?? null, month: s.month, seq: s.seq,
    gross: moneyToApi(s.grossAmount), refunds: moneyToApi(s.refundAmount), deductions: s.deductions, deductionTotal: moneyToApi(s.deductionTotal), net: moneyToApi(s.netAmount),
    carryIn: moneyToApi(s.carryIn), payable: moneyToApi(s.payableAmount), orderCount: s.orderCount, status: s.status, carriedIntoId: s.carriedIntoId,
    payout: s.payout ? payoutView(s.payout, names) : null,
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
    const names = await accountNames(db, [...by.values()].map((l) => supplierPayee(l[0]!.order.sellerType, l[0]!.order.sellerId)));
    preview = await Promise.all(
      [...by.values()].map(async (list) => {
        const { sellerType, sellerId } = list[0]!.order;
        const t = statementTotals(list, month);
        const carryIn = (await carriedFor(db, sellerType, sellerId!)).reduce((a, s) => a + s.payableAmount, ZERO);
        const payee = supplierPayee(sellerType, sellerId);
        return {
          sellerType, sellerId, sellerName: names.get(`${payee.accountKind}:${payee.accountId}`) ?? null, month, gross: moneyToApi(t.gross), refunds: moneyToApi(t.refunds),
          deductions: deductionsJson(t.deductions), deductionTotal: moneyToApi(t.deductionTotal), net: moneyToApi(t.net), carryIn: moneyToApi(carryIn), payable: moneyToApi(t.net + carryIn),
          orderCount: t.orderIds.length, lateRows: t.lateRows, status: "PREVIEW",
        };
      }),
    );
  }
  const names = await accountNames(db, [...payouts, ...stmts.map((s) => supplierPayee(s.sellerType, s.sellerId))]);
  const sum = (st?: string) => payouts.filter((p) => !st || p.status === st).reduce((a, p) => a + p.total, ZERO);
  return {
    month,
    closing: closing ? { id: closing.id, month: closing.month, closedAt: closing.closedAt.toISOString(), closedBy: closing.closedBy, reopenCount: closing.reopenCount, lastReopenAt: closing.lastReopenAt?.toISOString() ?? null } : null,
    statements: closing ? stmts.map((s) => statementView(s, names)) : preview,
    payouts: payouts.map((p) => payoutView(p, names)),
    totals: { all: moneyToApi(sum()), pending: moneyToApi(sum("PENDING")), paid: moneyToApi(sum("PAID")) },
    awaitingFulfilment: await awaitingFulfilment(db, month, now),
  };
}

/**
 * GET /api/admin/commerce/settlement/summary?groupBy=month|supplier&from=YYYY-MM&to=YYYY-MM — by settlement month of the
 * rows (= fulfilment month; paid-but-unfulfilled orders are not included): gross, refunds, fees per party (+VAT),
 * supplier net, platform revenue (platform-resolver fees + platform-sold remainders), ad fees (PAID partner invoices of
 * the month, month grouping only). Refunds before fulfilment are netted into gross, as in the statements.
 */
export async function commerceSummary(db: Db, actor: Actor, q: unknown) {
  if (!can(actor.role, "orders:manage")) throw forbidden();
  const b = summaryQuery.parse(q);
  if (b.from > b.to) throw new ApiError(400, "BAD_PERIOD", "기간이 올바르지 않습니다.");
  const rows = await db.orderSplit.findMany({ where: { month: { gte: b.from, lte: b.to } }, include: rowInclude });
  const ads = b.groupBy === "month" ? await db.partnerAdInvoice.findMany({ where: { month: { gte: b.from, lte: b.to }, status: "PAID" }, select: { month: true, amount: true, vatAmount: true } }) : [];
  type G = { key: string; sellerType?: string; sellerId?: string | null; gross: bigint; refunds: bigint; fees: Record<string, { code: string; nameKo: string; amount: bigint; vatAmount: bigint }>; supplierNet: bigint; platformRevenue: bigint; platformVat: bigint; adFees: bigint; adVat: bigint; orders: Set<string> };
  const groups = new Map<string, G>();
  const g = (key: string, extra: Partial<G> = {}) => {
    const x = groups.get(key) ?? { key, gross: ZERO, refunds: ZERO, fees: {}, supplierNet: ZERO, platformRevenue: ZERO, platformVat: ZERO, adFees: ZERO, adVat: ZERO, orders: new Set<string>(), ...extra };
    groups.set(key, x);
    return x;
  };
  for (const r of rows) {
    const x = b.groupBy === "month" ? g(r.month!) : g(supplierKey(r.order.sellerType, r.order.sellerId), { sellerType: r.order.sellerType, sellerId: r.order.sellerId });
    x.orders.add(r.orderId);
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
        x.platformVat += r.vatAmount;
      }
    }
  }
  for (const a of ads) {
    const x = g(a.month);
    x.adFees += a.amount;
    x.adVat += a.vatAmount;
  }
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
        ...(b.groupBy === "month" ? { adFees: moneyToApi(x.adFees), adVat: moneyToApi(x.adVat) } : {}),
      };
    }),
  };
}
