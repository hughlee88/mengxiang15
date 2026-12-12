/**
 * Per-store numbers (HANDOFF 2.3 매장 사장님 화면 / 4장 5번). The STORE owner gets counts for rent / estate / consult
 * inquiries only — the response goes through serializeStoreStats (allow-list), so shop/travel figures can never leak.
 * ADMIN additionally gets shop/travel sales of customers who came through the store, per category.
 */
import { z } from "zod";
import { moneyToApi } from "@/lib/money";
import { ApiError, forbidden, notFound } from "../errors";
import { getDb, type Db } from "../db";
import { can } from "../rbac/permissions";
import type { Actor } from "../rbac/ownership";
import { serializeStoreStats, type StoreStatsFull } from "../rbac/serializers";
import { ownSettlement } from "../settlement/reports";
import { kstYmd } from "../travel/policy";

/** inquiry kinds shown on the store dashboard (real estate + consult; never commerce) */
export const STORE_INQUIRY_KINDS = ["RENT", "ESTATE", "ASK", "LAND_REPORT"] as const; // LAND_REPORT: 사업자 결정 2026-12-04 (부동산 관련 문의로 매장 실적에 표시)
const MAX_RANGE_DAYS = 400;

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const periodQuery = z.object({ from: ymd.optional(), to: ymd.optional() });

/** KST calendar dates → [from 00:00 KST, (to + 1 day) 00:00 KST). Default: the current month (KST). */
export function parsePeriod(q: { from?: string; to?: string }, now = new Date()) {
  const kstToday = new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
  const from = q.from ?? kstToday.slice(0, 8) + "01";
  const to = q.to ?? kstToday;
  const start = new Date(from + "T00:00:00+09:00");
  const end = new Date(Date.parse(to + "T00:00:00+09:00") + 86_400_000);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= start) throw new ApiError(400, "BAD_PERIOD", "기간이 올바르지 않습니다.");
  if (end.getTime() - start.getTime() > MAX_RANGE_DAYS * 86_400_000) throw new ApiError(400, "PERIOD_TOO_LONG", `기간은 최대 ${MAX_RANGE_DAYS}일입니다.`);
  return { from, to, start, end };
}

type Period = ReturnType<typeof parsePeriod>;

const COMMERCE_KEYS = { LUXURY: "luxury", LIVING: "living", BEAUTY: "beauty", SPECIAL: "special", TRAVEL: "travel" } as const;

/** The store's fee shares in the period (real estate only — fee_splits never contain commerce). */
async function storeShares(db: Db, storeId: string, p: Period) {
  const r = await ownSettlement(db, { id: "", role: "STORE", storeId }, { from: p.from, to: p.to });
  return { estimated: r.totals.estimated, confirmed: r.totals.payable, paid: r.totals.paid };
}

export async function computeStoreStats(db: Db, storeId: string, p: Period, opts: { includeCommerce: boolean }): Promise<StoreStatsFull> {
  const store = await db.store.findUnique({ where: { id: storeId }, select: { id: true, code: true, name: true } });
  if (!store) throw notFound();
  const range = { gte: p.start, lt: p.end };
  const kinds = { in: [...STORE_INQUIRY_KINDS] };
  const [scans, visitorGroups, inquiries, consulted, contracts] = await Promise.all([
    db.scan.count({ where: { storeId, scannedAt: range } }),
    db.scan.groupBy({ by: ["visitorId"], where: { storeId, scannedAt: range } }),
    db.inquiry.count({ where: { storeId, kind: kinds, createdAt: range } }),
    db.inquiry.count({ where: { storeId, kind: kinds, consultedAt: range } }),
    db.contractSubmission.count({ where: { status: "CONFIRMED", reviewedAt: range, inquiry: { storeId, kind: kinds } } }),
  ]);
  const out: StoreStatsFull = {
    storeId: store.id, storeCode: store.code, storeName: store.name,
    period: { from: p.start.toISOString(), to: p.end.toISOString() },
    scans, visitors: visitorGroups.length, inquiries, consulted, contracts,
    shares: await storeShares(db, storeId, p),
    sharesNote: "정산 기준일: 광고료 입금 확인일(입금 전 건은 계약일, 이전 방식 계약은 대금 집행 완료일). estimated = 예상, confirmed = 지급 대상, paid = 지급 완료",
  };
  if (opts.includeCommerce) {
    // shop / travel orders of customers attributed to the store, by payment date (KST period; sales statistics — the
    // supplier settlement uses the fulfilment month instead, see commerce/settlement.ts); amount = paid − refunded
    const orders = await db.order.findMany({
      where: { storeId, paidAt: range, paidAmount: { not: null } },
      select: { category: true, paidAmount: true, refundAmount: true },
    });
    const commerce = { luxury: { count: 0, amount: 0 }, living: { count: 0, amount: 0 }, beauty: { count: 0, amount: 0 }, special: { count: 0, amount: 0 }, travel: { count: 0, amount: 0 } };
    for (const o of orders) {
      const net = (o.paidAmount ?? BigInt(0)) - o.refundAmount;
      if (net <= BigInt(0)) continue; // fully refunded orders are not sales
      const c = commerce[COMMERCE_KEYS[o.category]];
      c.count += 1;
      c.amount += moneyToApi(net);
    }
    // agency travel bookings (2026-12-09: the agency collects the money — not orders) of customers attributed to the store,
    // by the KST date the agency received the payment; amount = what the agency kept (paid − refunded), as for orders
    const kd = (d: Date) => new Date(kstYmd(d) + "T00:00:00.000Z");
    const bookings = await db.travelBooking.findMany({
      where: { inquiry: { storeId }, paymentReceivedOn: { gte: kd(p.start), lt: kd(p.end) }, keptAmount: { gt: 0 } },
      select: { keptAmount: true },
    });
    for (const b of bookings) {
      commerce.travel.count += 1;
      commerce.travel.amount += moneyToApi(b.keptAmount);
    }
    out.commerce = commerce;
  }
  return out;
}

/** GET /api/store/dashboard — STORE, own store only */
export async function storeDashboard(actor: Actor, q: unknown, db: Db = getDb(), now = new Date()) {
  if (actor.role !== "STORE" || !can(actor.role, "store:read_own") || !actor.storeId) throw forbidden();
  const p = parsePeriod(periodQuery.parse(q), now);
  const full = await computeStoreStats(db, actor.storeId, p, { includeCommerce: false });
  return serializeStoreStats("STORE", full);
}

/** GET /api/admin/stores/:id/stats — ADMIN (incl. commerce sales by category) */
export async function adminStoreStats(actor: Actor, storeId: string, q: unknown, db: Db = getDb(), now = new Date()) {
  if (!can(actor.role, "stats:commerce")) throw forbidden();
  const p = parsePeriod(periodQuery.parse(q), now);
  return serializeStoreStats("ADMIN", await computeStoreStats(db, storeId, p, { includeCommerce: true }));
}
