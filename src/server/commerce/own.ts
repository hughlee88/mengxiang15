/**
 * Supplier own commerce settlement — GET /api/seller/settlement (SELLER → own seller user, AGENCY → own agency,
 * ADVERTISER → own partner's ad fee invoices). The account comes from the session, never from the request.
 * Allow-listed fields only: no customer data (no user / visitor / inquiry ids, no QR store), no payee accounts of
 * other parties, no staff ids.
 */
import { moneyToApi } from "@/lib/money";
import { forbidden } from "../errors";
import type { Db } from "../db";
import type { Actor } from "../rbac/ownership";
import { can } from "../rbac/permissions";
import { kstMonthOf, kstDateOf } from "../settlement/months";
import { parsePeriod } from "../stores/stats";
import { currentLines, orderInclude, retainedOf } from "./orders";
import { serializeInvoice } from "./partner-invoices";
import { ownQuery } from "./schemas";
import { listBookings } from "../travel/bookings";
import { ownSellerAccountMasked } from "./suppliers";

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export function supplierOf(actor: Actor): { sellerType: "SELLER" | "AGENCY"; sellerId: string } | null {
  if (actor.role === "SELLER") return { sellerType: "SELLER", sellerId: actor.id };
  if (actor.role === "AGENCY" && actor.agencyId) return { sellerType: "AGENCY", sellerId: actor.agencyId };
  return null;
}

export async function supplierOwnSettlement(db: Db, actor: Actor, q: unknown, now = new Date()) {
  if (!can(actor.role, "commerce:settlement_own")) throw forbidden();
  const p = parsePeriod(ownQuery.parse(q), now);
  const months = { gte: kstMonthOf(p.start), lte: kstMonthOf(new Date(p.end.getTime() - 1)) };
  const note = `금액은 원 단위 정수입니다. 정산 월 = 이행 완료(쇼핑: 고객 수령 / 여행: 이용 완료) 시각의 한국 시간 월(이행 후 환불은 환불 시각의 월), 이미 결산한 달이면 다음 달. 결제됐지만 이행 전인 주문은 정산 전(settleMonth 없음)이며, 주문 목록은 결제일 기준입니다. 조회 기준 ${kstDateOf(now)}.`;

  if (actor.role === "ADVERTISER") {
    if (!actor.partnerId) throw forbidden();
    const inv = await db.partnerAdInvoice.findMany({ where: { partnerId: actor.partnerId, month: months, status: { not: "VOID" } }, include: { partner: { select: { name: true } } }, orderBy: { month: "desc" } });
    return {
      period: { from: p.from, to: p.to },
      kind: "AD" as const,
      invoices: inv.map((i) => serializeInvoice(i, false)),
      totals: { amount: inv.reduce((a, i) => a + moneyToApi(i.amount), 0), vat: inv.reduce((a, i) => a + moneyToApi(i.vatAmount), 0), paid: inv.filter((i) => i.status === "PAID").reduce((a, i) => a + moneyToApi(i.total), 0) },
      note,
    };
  }

  const sup = supplierOf(actor);
  if (!sup) throw forbidden();
  const [orders, statements] = await Promise.all([
    db.order.findMany({ where: { sellerType: sup.sellerType, sellerId: sup.sellerId, paidAt: { gte: p.start, lt: p.end } }, include: orderInclude, orderBy: { paidAt: "desc" }, take: 1000 }),
    db.sellerSettlement.findMany({
      where: { sellerType: sup.sellerType, sellerId: sup.sellerId, month: months },
      include: { payout: { select: { status: true, dueDate: true, paidAt: true } } },
      orderBy: [{ month: "desc" }, { seq: "desc" }],
    }),
  ]);
  const items = orders.map((o) => {
    const lines = currentLines(o);
    return {
      orderNo: o.orderNo,
      kind: o.kind,
      category: o.category,
      itemId: o.itemId,
      itemTitle: o.itemTitle,
      qty: o.qty,
      unitPrice: moneyToApi(o.unitPrice),
      amount: moneyToApi(o.amount),
      status: o.status,
      serviceDate: o.serviceDate ? o.serviceDate.toISOString().slice(0, 10) : null,
      paidAt: iso(o.paidAt),
      fulfilledAt: iso(o.fulfilledAt),
      cancelledAt: iso(o.cancelledAt),
      refundAmount: moneyToApi(o.refundAmount),
      retainedAmount: moneyToApi(retainedOf(o)),
      settleMonth: o.settleMonth,
      deductions: lines.filter((l) => !l.isSupplierRemainder).map((l) => ({ partyName: l.partyName, amount: moneyToApi(l.amount), vatAmount: moneyToApi(l.vatAmount) })),
      supplierNet: moneyToApi(lines.filter((l) => l.isSupplierRemainder).reduce((a, l) => a + l.amount, BigInt(0))),
      refunds: o.refunds.map((r) => ({ amount: moneyToApi(r.amount), refundedAt: iso(r.refundedAt), ruleCode: r.ruleCode })),
    };
  });
  // AGENCY (2026-12-09): travel results are recorded by the agency itself → commission it owes the platform
  const travel = actor.role === "AGENCY" ? (await listBookings(db, actor, {}, now)).totals : null;
  return {
    period: { from: p.from, to: p.to },
    kind: sup.sellerType,
    /** AGENCY: 여행 예약 실적·수수료 summary (all periods) — details at /admin/travel-bookings */
    travelCommission: travel ? { ...travel, link: "/admin/travel-bookings" } : null,
    /** SELLER: own settlement account as the operator entered it, masked (null = not entered yet) */
    payoutAccount: sup.sellerType === "SELLER" ? await ownSellerAccountMasked(db, sup.sellerId) : null,
    orders: items,
    statements: statements.map((s) => ({
      month: s.month, seq: s.seq, gross: moneyToApi(s.grossAmount), refunds: moneyToApi(s.refundAmount),
      deductions: Object.values((s.deductions ?? {}) as Record<string, { nameKo: string; amount: number; vatAmount: number }>).map((d) => ({ partyName: d.nameKo, amount: d.amount, vatAmount: d.vatAmount })),
      deductionTotal: moneyToApi(s.deductionTotal), net: moneyToApi(s.netAmount), carryIn: moneyToApi(s.carryIn), payable: moneyToApi(s.payableAmount), orderCount: s.orderCount, status: s.status,
      payout: s.payout ? { status: s.payout.status, dueDate: s.payout.dueDate.toISOString().slice(0, 10), paidAt: iso(s.payout.paidAt) } : null,
    })),
    totals: {
      orders: items.length,
      sales: items.reduce((a, i) => a + i.amount, 0),
      refunds: items.reduce((a, i) => a + i.refundAmount, 0),
      supplierNet: items.reduce((a, i) => a + i.supplierNet, 0),
      paid: statements.filter((s) => s.status === "PAID").reduce((a, s) => a + moneyToApi(s.payableAmount), 0),
    },
    note,
  };
}
