/**
 * 통계 API (HANDOFF 2.10) — DB flow: flag gating, permission, KST month / year boundaries, distinct visitors,
 * per-store and per-listing breakdowns, contract amounts (confirmed submissions by contract date), commerce.
 * THROWAWAY database only (`prisma migrate deploy` + `prisma db seed`); skipped unless M15_TEST_DATABASE_URL is set.
 * Assertions are deltas against a baseline taken before inserting, so seed data does not matter.
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiError } from "@/server/errors";
import type { Actor } from "@/server/rbac/ownership";

const URL = process.env.M15_TEST_DATABASE_URL;
const d = URL ? describe : describe.skip;
if (URL) process.env.DATABASE_URL = URL;
let storageDir = "";

async function code(p: Promise<unknown>): Promise<{ code: string; status: number } | null> {
  try {
    await p;
    return null;
  } catch (e) {
    if (e instanceof ApiError) return { code: e.code, status: e.status };
    throw e;
  }
}
let seq = 0;
const T = {
  octLast: new Date("2026-10-31T14:59:59.999Z"), // 2026-10-31 23:59:59.999 KST
  novFirst: new Date("2026-10-31T15:00:00.000Z"), // 2026-11-01 00:00 KST
  novMid: new Date("2026-11-10T03:00:00.000Z"),
  novLast: new Date("2026-11-30T14:59:59.999Z"),
  decFirst: new Date("2026-11-30T15:00:00.000Z"), // 2026-12-01 00:00 KST (outside Oct–Nov)
  y2025Last: new Date("2025-12-31T14:59:59.999Z"),
  y2026First: new Date("2025-12-31T15:00:00.000Z"),
};

d("admin stats (DB)", () => {
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let ST: typeof import("@/server/stats/admin");
  let S: typeof import("@/server/contracts/submissions");
  let raw: typeof import("@/server/raw/service");
  let O: typeof import("@/server/commerce/orders");
  let admin: Actor, broker1: Actor, store1: Actor, interp1: Actor;
  type Res = Awaited<ReturnType<typeof import("@/server/stats/admin")["adminStats"]>>;
  const MONTHS = { granularity: "month", from: "2026-10", to: "2026-11" };
  const bucket = (r: Res, k: string) => r.buckets.find((b) => b.key === k)!;
  const store = (r: Res, id: string | null) => r.byStore.find((s) => s.storeId === id) ?? { scans: 0, visitors: 0, inquiries: 0, consulted: 0, contracts: 0, brokerageFee: 0 };
  const listing = (r: Res, id: string) => r.byListing.find((l) => l.listingId === id) ?? { views: 0, inquiries: 0, contracts: 0 };

  async function newInquiry(patch: Record<string, unknown>) {
    const src = await db.inquiry.findUniqueOrThrow({ where: { id: "seed_inq_1" } });
    const { id: _i, createdAt: _c, updatedAt: _u, ...rest } = src as typeof src & { createdAt?: Date; updatedAt?: Date };
    void _i; void _c; void _u;
    const id = `stat_inq_${++seq}`;
    await db.inquiry.create({ data: { ...(rest as object), id, status: "CONTACTED", consultedAt: null, contractedAt: null, paidAt: null, deposit: null, monthlyRent: null, contractAmount: null, ...patch } as never });
    return id;
  }
  function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
    let done = false;
    return new ReadableStream({ pull(c) { if (done) return c.close(); c.enqueue(bytes); done = true; } });
  }
  async function confirmedContract(body: Record<string, unknown>) {
    const inq = await newInquiry({});
    const pdf = new Uint8Array(3000).fill(0x42);
    pdf.set([..."%PDF-1.7\n"].map((c) => c.charCodeAt(0)));
    pdf.set([...`%stats-${Date.now()}-${++seq}`].map((c) => c.charCodeAt(0)), 16);
    const doc = (await raw.uploadRawAsset(broker1, "seed_r1", { body: streamOf(pdf), name: "c.pdf", contentLength: pdf.length, contentType: "application/pdf", purpose: "contract" }, "ip")).asset;
    await S.submitContract(db, broker1, inq, { leaseStart: "2026-12-01", leaseEnd: "2027-11-30", ...body, dealKind: "LEASE", documentRawAssetId: doc.id, adFeeAmount: 77_000 });
    await S.confirmContractSubmission(db, admin, inq, {});
    // 중개보수 (reference rows) only — the AD_FEE row (77,000) must not be counted again as brokerage fee
    const fees = await db.brokerageFee.findMany({ where: { contract: { currentForInquiryId: inq } }, select: { feeAmount: true, side: true } });
    expect(fees.filter((f) => f.side === "AD_FEE").map((f) => Number(f.feeAmount))).toEqual([77_000]);
    return fees.filter((f) => f.side !== "AD_FEE").reduce((a, f) => a + Number(f.feeAmount), 0);
  }

  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(os.tmpdir(), "m15-stats-"));
    process.env.STORAGE_DIR = storageDir;
    db = (await import("@/server/db")).getDb();
    ST = await import("@/server/stats/admin");
    S = await import("@/server/contracts/submissions");
    raw = await import("@/server/raw/service");
    O = await import("@/server/commerce/orders");
    const u = async (email: string) => {
      const x = await db.user.findUniqueOrThrow({ where: { email } });
      return { id: x.id, role: x.role, officeId: x.officeId, storeId: x.storeId } as Actor;
    };
    [admin, broker1, store1, interp1] = await Promise.all(["admin", "broker1", "store1", "interp1"].map((n) => u(`${n}@m15.local`)));
  });
  afterAll(async () => {
    await db?.$disconnect();
    if (storageDir) await rm(storageDir, { recursive: true, force: true });
  });

  it("flag `stats` off → 404 FEATURE_DISABLED; non-ADMIN → 403 regardless of the flag", async () => {
    await db.featureFlag.upsert({ where: { key: "stats" }, create: { key: "stats", enabled: false }, update: { enabled: false } });
    expect(await code(ST.adminStats(db, admin, MONTHS))).toEqual({ code: "FEATURE_DISABLED", status: 404 });
    for (const a of [broker1, store1, interp1]) expect(await code(ST.adminStats(db, a, MONTHS))).toEqual({ code: "FORBIDDEN", status: 403 });
    await db.featureFlag.update({ where: { key: "stats" }, data: { enabled: true } });
    for (const a of [broker1, store1, interp1]) expect(await code(ST.adminStats(db, a, MONTHS))).toEqual({ code: "FORBIDDEN", status: 403 });
    const r = await ST.adminStats(db, admin, MONTHS);
    expect(r.buckets.map((b) => b.key)).toEqual(["2026-10", "2026-11"]);
    expect(r.period).toMatchObject({ from: "2026-10", to: "2026-11", start: "2026-09-30T15:00:00.000Z", end: "2026-11-30T15:00:00.000Z" });
  });

  it("KST month / year boundaries, distinct visitors, breakdowns, contract amounts, commerce", async () => {
    const before = await ST.adminStats(db, admin, MONTHS);
    const beforeY = await ST.adminStats(db, admin, { granularity: "year", from: "2025", to: "2026" });

    // visitors (cookie ids) + page views
    const [v1, v2, v3] = ["stat_v1_aaaaaaaaaaaaaaaa", "stat_v2_aaaaaaaaaaaaaaaa", "stat_v3_aaaaaaaaaaaaaaaa"];
    await db.visitor.createMany({ data: [v1, v2, v3].map((id) => ({ id })) });
    await db.pageView.createMany({
      data: [
        { visitorId: v1, path: "/zh-CN/listings/seed_r1", at: T.octLast },
        { visitorId: v1, path: "/zh-CN/listings/seed_r1", at: T.novFirst },
        { visitorId: v2, path: "/ko/listings/seed_r1/", at: T.novMid },
        { visitorId: v2, path: "/zh-CN/listings/seed_r1/extra", at: T.novMid }, // not a detail page
        { visitorId: null, path: "/zh-CN", at: T.novLast },
        { visitorId: v3, path: "/zh-CN/listings/seed_r1", at: T.decFirst }, // outside Oct–Nov
        { visitorId: v3, path: "/zh-CN", at: T.y2025Last },
        { visitorId: v3, path: "/zh-CN", at: T.y2026First },
      ],
    });
    await db.scan.createMany({
      data: [
        { storeId: "seed_store_1", visitorId: v1, scannedAt: T.octLast },
        { storeId: "seed_store_1", visitorId: v1, scannedAt: T.novFirst },
        { storeId: "seed_store_1", visitorId: v2, scannedAt: T.novLast },
        { storeId: "seed_store_2", visitorId: v3, scannedAt: T.decFirst },
      ],
    });
    // inquiries: Oct (RENT on seed_r1, store 1), Nov (ASK, no store) consulted on the last KST ms of Nov, Dec consult excluded
    await newInquiry({ kind: "RENT", targetType: "listing", targetId: "seed_r1", storeId: "seed_store_1", createdAt: T.octLast });
    await newInquiry({ kind: "ASK", targetType: null, targetId: null, storeId: null, attributionMethod: "NONE", createdAt: T.novFirst, consultedAt: T.novLast });
    await newInquiry({ kind: "ASK", targetType: null, targetId: null, storeId: null, attributionMethod: "NONE", createdAt: T.decFirst, consultedAt: T.decFirst });

    // confirmed contracts (inquiries copied from seed_inq_1 → store seed_store_1, listing seed_r1); 계약일 = KST date
    const fee1 = await confirmedContract({ contractDate: "2026-10-31", deposit: 10_000_000, monthlyRent: 500_000 });
    const fee2 = await confirmedContract({ contractDate: "2026-11-01", deposit: 30_000_000 });
    // a submitted (not confirmed) contract is not counted
    const pending = await newInquiry({});
    const pdf = new Uint8Array(3000).fill(0x43);
    pdf.set([..."%PDF-1.7\n"].map((c) => c.charCodeAt(0)));
    const doc = (await raw.uploadRawAsset(broker1, "seed_r1", { body: streamOf(pdf), name: "p.pdf", contentLength: pdf.length, contentType: "application/pdf", purpose: "contract" }, "ip")).asset;
    await S.submitContract(db, broker1, pending, { dealKind: "LEASE", contractDate: "2026-11-02", deposit: 99_000_000, leaseStart: "2026-12-01", leaseEnd: "2027-11-30", documentRawAssetId: doc.id, adFeeAmount: 100_000 });

    // commerce: one order paid on the first KST instant of November
    const o = await O.createOrder(db, admin as never, { kind: "SHOP", itemId: "seed_shop_x3" });
    await O.confirmPayment(db, admin as never, o.order.id, { method: "TRANSFER", amount: o.order.amount, paidAt: T.novFirst.toISOString(), reference: "stat-1" });

    const after = await ST.adminStats(db, admin, MONTHS);
    const afterY = await ST.adminStats(db, admin, { granularity: "year", from: "2025", to: "2026" });
    const delta = (k: string, f: (b: Res["buckets"][number]) => number) => f(bucket(after, k)) - f(bucket(before, k));

    // October
    expect(delta("2026-10", (b) => b.pageViews)).toBe(1);
    expect(delta("2026-10", (b) => b.visitors)).toBe(1);
    expect(delta("2026-10", (b) => b.qrScans)).toBe(1);
    expect(delta("2026-10", (b) => b.inquiries.total)).toBe(1);
    expect(delta("2026-10", (b) => b.inquiries.byKind.RENT ?? 0)).toBe(1);
    expect(delta("2026-10", (b) => b.consulted)).toBe(0);
    expect(delta("2026-10", (b) => b.contracts)).toBe(1);
    expect(delta("2026-10", (b) => b.contractAmounts.deposit)).toBe(10_000_000);
    expect(delta("2026-10", (b) => b.contractAmounts.monthlyRent)).toBe(500_000);
    expect(delta("2026-10", (b) => b.contractAmounts.brokerageFee)).toBe(fee1);
    expect(fee1).toBeGreaterThan(0);
    expect(delta("2026-10", (b) => b.commerce.orders)).toBe(0);
    // November
    expect(delta("2026-11", (b) => b.pageViews)).toBe(4);
    expect(delta("2026-11", (b) => b.visitors)).toBe(2); // v1, v2 (null visitor not counted)
    expect(delta("2026-11", (b) => b.qrScans)).toBe(2);
    expect(delta("2026-11", (b) => b.inquiries.total)).toBe(1);
    expect(delta("2026-11", (b) => b.inquiries.byKind.ASK ?? 0)).toBe(1);
    expect(delta("2026-11", (b) => b.consulted)).toBe(1);
    expect(delta("2026-11", (b) => b.contracts)).toBe(1);
    expect(delta("2026-11", (b) => b.contractAmounts.deposit)).toBe(30_000_000);
    expect(delta("2026-11", (b) => b.contractAmounts.brokerageFee)).toBe(fee2);
    expect(delta("2026-11", (b) => b.commerce.orders)).toBe(1);
    expect(delta("2026-11", (b) => b.commerce.paidAmount)).toBe(o.order.amount);
    // totals: visitors distinct over the whole period (v1 in both months counts once)
    expect(after.totals.visitors - before.totals.visitors).toBe(2);
    expect(after.totals.pageViews - before.totals.pageViews).toBe(5);
    expect(after.totals.contracts - before.totals.contracts).toBe(2);
    expect(after.totals.contractAmounts.deposit - before.totals.contractAmounts.deposit).toBe(40_000_000);
    expect(Number.isInteger(after.totals.contractAmounts.brokerageFee)).toBe(true);

    // per store
    const s1a = store(after, "seed_store_1"), s1b = store(before, "seed_store_1");
    expect(s1a.scans - s1b.scans).toBe(3);
    expect(s1a.visitors - s1b.visitors).toBe(2); // v1 twice + v2
    expect(s1a.inquiries - s1b.inquiries).toBe(1);
    expect(s1a.contracts - s1b.contracts).toBe(2);
    expect(s1a.brokerageFee - s1b.brokerageFee).toBe(fee1 + fee2);
    expect(store(after, "seed_store_2").scans - store(before, "seed_store_2").scans).toBe(0); // December scan
    expect(store(after, null).inquiries - store(before, null).inquiries).toBe(1);
    expect(store(after, null).consulted - store(before, null).consulted).toBe(1);
    const s1 = after.byStore.find((s) => s.storeId === "seed_store_1")!;
    expect(s1.code).toBeTruthy();
    expect(Object.keys(s1).sort()).toEqual(["brokerageFee", "code", "consulted", "contracts", "inquiries", "name", "nameZh", "scans", "storeId", "visitors"]);

    // per listing
    const la = listing(after, "seed_r1"), lb = listing(before, "seed_r1");
    expect(la.views - lb.views).toBe(3);
    expect(la.inquiries - lb.inquiries).toBe(1);
    expect(la.contracts - lb.contracts).toBe(2);
    const lr = after.byListing.find((l) => l.listingId === "seed_r1")!;
    expect(lr.listingNo).toMatch(/^R-\d+$/);
    expect(typeof lr.title).toBe("string");
    expect((await ST.adminStats(db, admin, { ...MONTHS, n: "1" })).byListing.length).toBeLessThanOrEqual(1);

    // year granularity: 2025-12-31 23:59:59.999 KST → 2025, one ms later → 2026
    const ydelta = (k: string, f: (b: Res["buckets"][number]) => number) => f(bucket(afterY, k)) - f(bucket(beforeY, k));
    expect(afterY.buckets.map((b) => b.key)).toEqual(["2025", "2026"]);
    expect(ydelta("2025", (b) => b.pageViews)).toBe(1);
    expect(ydelta("2026", (b) => b.pageViews)).toBe(7);
    expect(ydelta("2026", (b) => b.contracts)).toBe(2);
    expect(ydelta("2026", (b) => b.qrScans)).toBe(4);
  });

  it("bad query → validation / period errors", async () => {
    await expect(ST.adminStats(db, admin, { granularity: "week" })).rejects.toThrow();
    expect(await code(ST.adminStats(db, admin, { from: "2026-11", to: "2026-10" }))).toEqual({ code: "BAD_PERIOD", status: 400 });
  });
});
