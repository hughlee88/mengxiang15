/**
 * 통계 (HANDOFF 2.10) — GET /api/admin/stats. ADMIN only (`stats:read`), behind the feature flag `stats`.
 *
 * Monthly / yearly buckets in KST (Asia/Seoul, UTC+9, no DST) of:
 *  - visitors   = distinct page_views.visitor_id (bots are dropped when the beacon is written), pageViews = rows
 *  - qrScans    = scans rows
 *  - inquiries  = inquiries by createdAt (+ per kind); consulted = inquiries by consultedAt (상담진행 시각)
 *  - contracts  = ADMIN-confirmed contract submissions whose contract is live, by contractDate (계약일, a KST calendar
 *                 date); amounts from the confirmed contract; brokerageFee = Σ brokerage_fees.fee_amount of the paying sides (VAT excluded;
 *                 a reference figure for ad-fee contracts — the 광고료 row (side AD_FEE) is not counted)
 *  - commerce   = shop / travel orders by paidAt: count, Σ paid, Σ refunded (of those orders)
 *  - travelBookings = agency travel bookings (agency collects the money, 2026-12-09) by the KST date the agency received
 *                 the payment: count, Σ received, Σ refunded to customers
 * Breakdowns: per QR store (scans / distinct scan visitors / inquiries / consulted / contracts / brokerage fee, plus one
 * "귀속 없음" row with storeId null when unattributed records exist) and the top N listings by inquiries
 * (views = page_views whose path is /listings/:id or /:locale/listings/:id).
 *
 * Everything is aggregated in SQL (GROUP BY); money is summed as bigint and returned as integer won.
 * The response is ADMIN-only and never built for a STORE account.
 */
import { z } from "zod";
import { moneyToApi } from "@/lib/money";
import { ApiError, forbidden } from "../errors";
import { Prisma, type Db } from "../db";
import { requireFeature } from "../flags";
import type { Actor } from "../rbac/ownership";
import { can } from "../rbac/permissions";
import { kstMonthOf, nextMonth } from "../settlement/months";

export const STATS_FLAG = "stats";
const Y_OR_YM = /^\d{4}(-(0[1-9]|1[0-2]))?$/;
/** longest period (months) one request may cover */
export const STATS_MAX_MONTHS = 120;

export const statsQuery = z.object({
  granularity: z.enum(["month", "year"]).default("month"),
  /** YYYY-MM (or YYYY: from → January, to → December) */
  from: z.string().regex(Y_OR_YM).optional(),
  to: z.string().regex(Y_OR_YM).optional(),
  /** top N listings by inquiries */
  n: z.coerce.number().int().min(1).max(200).default(50),
});
export type Granularity = "month" | "year";

const mIndex = (ym: string) => Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1;
const mOf = (i: number) => `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;

/** Resolve the KST month range. Default: last 12 months (month) / the current year (year). */
export function resolveStatsPeriod(q: { granularity: Granularity; from?: string; to?: string }, now = new Date()) {
  const cur = kstMonthOf(now);
  const norm = (v: string, end: boolean) => (v.length === 4 ? `${v}-${end ? "12" : "01"}` : v);
  const to = q.to ? norm(q.to, true) : q.granularity === "year" ? `${(q.from ?? cur).slice(0, 4)}-12` : cur;
  const from = q.from ? norm(q.from, false) : q.granularity === "year" ? `${to.slice(0, 4)}-01` : mOf(mIndex(to) - 11);
  const months = mIndex(to) - mIndex(from) + 1;
  if (months < 1) throw new ApiError(400, "BAD_PERIOD", "기간이 올바르지 않습니다.");
  if (months > STATS_MAX_MONTHS) throw new ApiError(400, "PERIOD_TOO_LONG", `기간은 최대 ${STATS_MAX_MONTHS}개월입니다.`);
  const keys: string[] = [];
  for (let i = mIndex(from); i <= mIndex(to); i++) {
    const k = q.granularity === "month" ? mOf(i) : mOf(i).slice(0, 4);
    if (keys[keys.length - 1] !== k) keys.push(k);
  }
  const start = new Date(`${from}-01T00:00:00+09:00`);
  const endMonth = nextMonth(to);
  const end = new Date(`${endMonth}-01T00:00:00+09:00`);
  return { from, to, keys, start, end, dateFrom: `${from}-01`, dateEnd: `${endMonth}-01` };
}

/** timestamp(3) columns hold UTC wall time → compare against naive UTC literals (independent of the session TZ) */
const utcNaive = (d: Date) => d.toISOString().slice(0, 23).replace("T", " ");

type Big = string | null;
const big = (v: Big | undefined) => moneyToApi(BigInt(v ?? "0"));

interface Bucket {
  key: string;
  visitors: number;
  pageViews: number;
  qrScans: number;
  inquiries: { total: number; byKind: Record<string, number> };
  consulted: number;
  contracts: number;
  contractAmounts: { deposit: number; monthlyRent: number; annualRent: number; salePrice: number; brokerageFee: number };
  commerce: { orders: number; paidAmount: number; refunds: number };
  travelBookings: { count: number; amount: number; refunds: number };
}
const emptyBucket = (key: string): Bucket => ({
  key, visitors: 0, pageViews: 0, qrScans: 0, inquiries: { total: 0, byKind: {} }, consulted: 0, contracts: 0,
  contractAmounts: { deposit: 0, monthlyRent: 0, annualRent: 0, salePrice: 0, brokerageFee: 0 },
  commerce: { orders: 0, paidAmount: 0, refunds: 0 },
  travelBookings: { count: 0, amount: 0, refunds: 0 },
});

export async function computeAdminStats(db: Db, q: z.infer<typeof statsQuery>, now = new Date()) {
  const p = resolveStatsPeriod(q, now);
  const fmt = q.granularity === "month" ? "YYYY-MM" : "YYYY";
  // column names / format are constants of this module (never user input)
  const tsKey = (col: string) => Prisma.raw(`to_char(${col} + interval '9 hours', '${fmt}')`);
  const dKey = (col: string) => Prisma.raw(`to_char(${col}, '${fmt}')`);
  const s = utcNaive(p.start);
  const e = utcNaive(p.end);
  const inRange = (col: string) => Prisma.sql`${Prisma.raw(col)} >= ${s}::timestamp AND ${Prisma.raw(col)} < ${e}::timestamp`;
  const confirmed = Prisma.sql`
    FROM contract_submissions cs
    JOIN contracts c ON c.id = cs.contract_id AND c.current_for_inquiry_id IS NOT NULL
    LEFT JOIN LATERAL (SELECT SUM(bf.fee_amount) FILTER (WHERE bf.side <> 'AD_FEE') AS fee FROM brokerage_fees bf WHERE bf.contract_id = c.id) f ON TRUE
    WHERE cs.status = 'CONFIRMED' AND cs.contract_date >= ${p.dateFrom}::date AND cs.contract_date < ${p.dateEnd}::date`;
  const listingViewId = Prisma.raw(`substring(pv.path from '^(?:/[A-Za-z-]{2,10})?/listings/([^/]+)/?$')`);

  const [pv, pvTotal, scans, inq, cons, contracts, orders, bookings, stScans, stInq, stCons, stContracts, stores, listings] = await Promise.all([
    db.$queryRaw<{ key: string; pv: number; v: number }[]>`
      SELECT ${tsKey("at")} AS key, COUNT(*)::int AS pv, COUNT(DISTINCT visitor_id)::int AS v
      FROM page_views WHERE ${inRange("at")} GROUP BY 1`,
    db.$queryRaw<{ v: number }[]>`SELECT COUNT(DISTINCT visitor_id)::int AS v FROM page_views WHERE ${inRange("at")}`,
    db.$queryRaw<{ key: string; n: number }[]>`
      SELECT ${tsKey("scanned_at")} AS key, COUNT(*)::int AS n FROM scans WHERE ${inRange("scanned_at")} GROUP BY 1`,
    db.$queryRaw<{ key: string; kind: string; n: number }[]>`
      SELECT ${tsKey("created_at")} AS key, kind::text AS kind, COUNT(*)::int AS n FROM inquiries WHERE ${inRange("created_at")} GROUP BY 1, 2`,
    db.$queryRaw<{ key: string; n: number }[]>`
      SELECT ${tsKey("consulted_at")} AS key, COUNT(*)::int AS n FROM inquiries WHERE ${inRange("consulted_at")} GROUP BY 1`,
    db.$queryRaw<{ key: string; n: number; deposit: Big; monthly: Big; annual: Big; sale: Big; fee: Big }[]>`
      SELECT ${dKey("cs.contract_date")} AS key, COUNT(*)::int AS n,
        SUM(c.deposit)::text AS deposit, SUM(c.monthly_rent)::text AS monthly, SUM(c.annual_rent)::text AS annual,
        SUM(c.contract_amount)::text AS sale, SUM(f.fee)::text AS fee
      ${confirmed} GROUP BY 1`,
    db.$queryRaw<{ key: string; n: number; paid: Big; refunds: Big }[]>`
      SELECT ${tsKey("paid_at")} AS key, COUNT(*)::int AS n, SUM(paid_amount)::text AS paid, SUM(refund_amount)::text AS refunds
      FROM orders WHERE paid_amount IS NOT NULL AND ${inRange("paid_at")} GROUP BY 1`,
    db.$queryRaw<{ key: string; n: number; amount: Big; refunds: Big }[]>`
      SELECT ${dKey("payment_received_on")} AS key, COUNT(*)::int AS n, SUM(amount)::text AS amount, SUM(refund_amount)::text AS refunds
      FROM travel_bookings WHERE payment_received_on >= ${p.dateFrom}::date AND payment_received_on < ${p.dateEnd}::date GROUP BY 1`,
    db.$queryRaw<{ id: string; n: number; v: number }[]>`
      SELECT store_id AS id, COUNT(*)::int AS n, COUNT(DISTINCT visitor_id)::int AS v FROM scans WHERE ${inRange("scanned_at")} GROUP BY 1`,
    db.$queryRaw<{ id: string | null; n: number }[]>`
      SELECT store_id AS id, COUNT(*)::int AS n FROM inquiries WHERE ${inRange("created_at")} GROUP BY 1`,
    db.$queryRaw<{ id: string | null; n: number }[]>`
      SELECT store_id AS id, COUNT(*)::int AS n FROM inquiries WHERE ${inRange("consulted_at")} GROUP BY 1`,
    db.$queryRaw<{ id: string | null; n: number; fee: Big }[]>`
      SELECT i.store_id AS id, COUNT(*)::int AS n, SUM(f.fee)::text AS fee
      FROM contract_submissions cs
      JOIN contracts c ON c.id = cs.contract_id AND c.current_for_inquiry_id IS NOT NULL
      JOIN inquiries i ON i.id = cs.inquiry_id
      LEFT JOIN LATERAL (SELECT SUM(bf.fee_amount) FILTER (WHERE bf.side <> 'AD_FEE') AS fee FROM brokerage_fees bf WHERE bf.contract_id = c.id) f ON TRUE
      WHERE cs.status = 'CONFIRMED' AND cs.contract_date >= ${p.dateFrom}::date AND cs.contract_date < ${p.dateEnd}::date
      GROUP BY 1`,
    db.store.findMany({ select: { id: true, code: true, name: true, nameZh: true }, orderBy: { code: "asc" } }),
    db.$queryRaw<{ id: string; listing_no: string; title: string | null; views: number; inquiries: number; contracts: number }[]>`
      WITH inq AS (
        SELECT target_id AS id, COUNT(*)::int AS n FROM inquiries
        WHERE target_type = 'listing' AND target_id IS NOT NULL AND ${inRange("created_at")} GROUP BY 1
      ), con AS (
        SELECT cs.listing_id AS id, COUNT(*)::int AS n
        FROM contract_submissions cs JOIN contracts c ON c.id = cs.contract_id AND c.current_for_inquiry_id IS NOT NULL
        WHERE cs.status = 'CONFIRMED' AND cs.contract_date >= ${p.dateFrom}::date AND cs.contract_date < ${p.dateEnd}::date GROUP BY 1
      ), pvs AS (
        SELECT ${listingViewId} AS id, COUNT(*)::int AS n FROM page_views pv
        WHERE pv.path LIKE '%/listings/%' AND ${inRange("pv.at")} GROUP BY 1
      ), ids AS (SELECT id FROM inq UNION SELECT id FROM con UNION SELECT id FROM pvs WHERE id IS NOT NULL)
      SELECT l.id, l.listing_no, t.title, COALESCE(pvs.n, 0) AS views, COALESCE(inq.n, 0) AS inquiries, COALESCE(con.n, 0) AS contracts
      FROM ids JOIN listings l ON l.id = ids.id
      LEFT JOIN inq ON inq.id = l.id LEFT JOIN con ON con.id = l.id LEFT JOIN pvs ON pvs.id = l.id
      LEFT JOIN listing_i18n t ON t.listing_id = l.id AND t.lang = 'ko'
      ORDER BY inquiries DESC, contracts DESC, views DESC, l.listing_no ASC
      LIMIT ${q.n}`,
  ]);

  const buckets = new Map(p.keys.map((k) => [k, emptyBucket(k)]));
  const b = (k: string) => {
    let x = buckets.get(k);
    if (!x) buckets.set(k, (x = emptyBucket(k))); // cannot happen (rows are range-filtered); kept for safety
    return x;
  };
  for (const r of pv) Object.assign(b(r.key), { pageViews: r.pv, visitors: r.v });
  for (const r of scans) b(r.key).qrScans = r.n;
  for (const r of inq) {
    const x = b(r.key).inquiries;
    x.total += r.n;
    x.byKind[r.kind] = (x.byKind[r.kind] ?? 0) + r.n;
  }
  for (const r of cons) b(r.key).consulted = r.n;
  for (const r of contracts) {
    const x = b(r.key);
    x.contracts = r.n;
    x.contractAmounts = { deposit: big(r.deposit), monthlyRent: big(r.monthly), annualRent: big(r.annual), salePrice: big(r.sale), brokerageFee: big(r.fee) };
  }
  for (const r of orders) b(r.key).commerce = { orders: r.n, paidAmount: big(r.paid), refunds: big(r.refunds) };
  for (const r of bookings) b(r.key).travelBookings = { count: r.n, amount: big(r.amount), refunds: big(r.refunds) };
  const list = [...buckets.values()].sort((a, c) => a.key.localeCompare(c.key));

  // totals: sums of the buckets, except visitors (distinct over the whole period). Money sums stay integer (safe range
  // is checked per bucket by moneyToApi; the totals are checked again below).
  const totals = emptyBucket(`${p.from}~${p.to}`);
  const sumSafe = (a: number, c: number) => moneyToApi(BigInt(a) + BigInt(c));
  for (const x of list) {
    totals.pageViews += x.pageViews;
    totals.qrScans += x.qrScans;
    totals.inquiries.total += x.inquiries.total;
    for (const [k, n] of Object.entries(x.inquiries.byKind)) totals.inquiries.byKind[k] = (totals.inquiries.byKind[k] ?? 0) + n;
    totals.consulted += x.consulted;
    totals.contracts += x.contracts;
    for (const k of Object.keys(totals.contractAmounts) as (keyof Bucket["contractAmounts"])[]) totals.contractAmounts[k] = sumSafe(totals.contractAmounts[k], x.contractAmounts[k]);
    totals.commerce.orders += x.commerce.orders;
    totals.commerce.paidAmount = sumSafe(totals.commerce.paidAmount, x.commerce.paidAmount);
    totals.commerce.refunds = sumSafe(totals.commerce.refunds, x.commerce.refunds);
    totals.travelBookings.count += x.travelBookings.count;
    totals.travelBookings.amount = sumSafe(totals.travelBookings.amount, x.travelBookings.amount);
    totals.travelBookings.refunds = sumSafe(totals.travelBookings.refunds, x.travelBookings.refunds);
  }
  totals.visitors = pvTotal[0]?.v ?? 0;
  const { key: _key, ...totalsOut } = totals;
  void _key;

  // per store (all stores, plus "귀속 없음" when unattributed records exist)
  type StoreRow = { storeId: string | null; code: string | null; name: string | null; nameZh: string | null; scans: number; visitors: number; inquiries: number; consulted: number; contracts: number; brokerageFee: number };
  const rows = new Map<string | null, StoreRow>(stores.map((st) => [st.id, { storeId: st.id, code: st.code, name: st.name, nameZh: st.nameZh, scans: 0, visitors: 0, inquiries: 0, consulted: 0, contracts: 0, brokerageFee: 0 }]));
  const row = (id: string | null) => {
    let r = rows.get(id);
    if (!r) rows.set(id, (r = { storeId: id, code: null, name: null, nameZh: null, scans: 0, visitors: 0, inquiries: 0, consulted: 0, contracts: 0, brokerageFee: 0 }));
    return r;
  };
  for (const r of stScans) Object.assign(row(r.id), { scans: r.n, visitors: r.v });
  for (const r of stInq) row(r.id).inquiries = r.n;
  for (const r of stCons) row(r.id).consulted = r.n;
  for (const r of stContracts) Object.assign(row(r.id), { contracts: r.n, brokerageFee: big(r.fee) });
  const byStore = [...rows.values()].sort(
    (a, c) => c.inquiries - a.inquiries || c.contracts - a.contracts || c.scans - a.scans || (a.code ?? "￿").localeCompare(c.code ?? "￿"),
  );

  const byListing = listings.map((l) => ({ listingId: l.id, listingNo: l.listing_no, title: l.title ?? "", views: l.views, inquiries: l.inquiries, contracts: l.contracts }));

  return {
    granularity: q.granularity,
    period: { from: p.from, to: p.to, start: p.start.toISOString(), end: p.end.toISOString(), timezone: "Asia/Seoul" },
    buckets: list,
    byStore,
    byListing,
    totals: totalsOut,
  };
}

/** GET /api/admin/stats — ADMIN (`stats:read`); 404 FEATURE_DISABLED while the `stats` flag is off */
export async function adminStats(db: Db, actor: Actor, q: unknown, now = new Date()) {
  if (!can(actor.role, "stats:read")) throw forbidden();
  await requireFeature(db, STATS_FLAG);
  return computeAdminStats(db, statsQuery.parse(q), now);
}
