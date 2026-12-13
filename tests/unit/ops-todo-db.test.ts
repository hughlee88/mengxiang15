/**
 * 오늘 할 일 (GET /api/admin/todo, src/server/ops/todo.ts) — DB: ADMIN only; each count moves with the rule of the
 * screen it links to (approval queue, 15-minute first contact, contract confirm, ad fee + VAT not fully paid, unpaid
 * travel commission of final bookings, PENDING payouts), and the 통계 flag.
 * THROWAWAY database only (`prisma migrate deploy` + `prisma db seed`); skipped unless M15_TEST_DATABASE_URL is set.
 * Assertions are deltas against a baseline, so seed data does not matter.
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
let seq = 0;

async function code(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    if (e instanceof ApiError) return e.code;
    throw e;
  }
}
const futureDay = (days: number) => new Date(Date.now() + 9 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);

d("오늘 할 일 counts (DB)", () => {
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let T: typeof import("@/server/ops/todo");
  let S: typeof import("@/server/contracts/submissions");
  let AF: typeof import("@/server/settlement/ad-fee");
  let raw: typeof import("@/server/raw/service");
  let INQ: typeof import("@/server/inquiries/service");
  let TB: typeof import("@/server/travel/bookings");
  let admin: Actor, broker1: Actor, interp1: Actor, agency1: Actor;
  const todo = () => T.opsTodo(admin, db);

  async function newInquiry(patch: Record<string, unknown>) {
    const src = await db.inquiry.findUniqueOrThrow({ where: { id: "seed_inq_1" } });
    const { id: _i, createdAt: _c, updatedAt: _u, ...rest } = src as typeof src & { createdAt?: Date; updatedAt?: Date };
    void _i; void _c; void _u;
    const id = `todo_inq_${++seq}`;
    await db.inquiry.create({ data: { ...(rest as object), id, status: "CONTACTED", consultedAt: null, contractedAt: null, paidAt: null, ...patch } as never });
    return id;
  }
  function streamOf(bytes: Uint8Array): ReadableStream<Uint8Array> {
    let done = false;
    return new ReadableStream({ pull(c) { if (done) return c.close(); c.enqueue(bytes); done = true; } });
  }
  async function submitted() {
    const inq = await newInquiry({});
    const pdf = new Uint8Array(3000).fill(0x42);
    pdf.set([..."%PDF-1.7\n"].map((c) => c.charCodeAt(0)));
    pdf.set([...`%todo-${Date.now()}-${++seq}`].map((c) => c.charCodeAt(0)), 16);
    const doc = (await raw.uploadRawAsset(broker1, "seed_r1", { body: streamOf(pdf), name: "c.pdf", contentLength: pdf.length, contentType: "application/pdf", purpose: "contract" }, "ip")).asset;
    await S.submitContract(db, broker1, inq, { contractDate: "2026-11-20", leaseStart: "2026-12-01", leaseEnd: "2027-11-30", deposit: 1_000_000, monthlyRent: 500_000, dealKind: "LEASE", documentRawAssetId: doc.id, adFeeAmount: 77_000 });
    return inq;
  }

  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(os.tmpdir(), "m15-todo-"));
    process.env.STORAGE_DIR = storageDir;
    db = (await import("@/server/db")).getDb();
    T = await import("@/server/ops/todo");
    S = await import("@/server/contracts/submissions");
    AF = await import("@/server/settlement/ad-fee");
    raw = await import("@/server/raw/service");
    INQ = await import("@/server/inquiries/service");
    TB = await import("@/server/travel/bookings");
    const u = async (email: string) => {
      const x = await db.user.findFirstOrThrow({ where: { email } });
      return { id: x.id, role: x.role, officeId: x.officeId, storeId: x.storeId, agencyId: x.agencyId, partnerId: x.partnerId } as Actor;
    };
    [admin, broker1, interp1, agency1] = await Promise.all(["admin", "broker1", "interp1", "agency1"].map((n) => u(`${n}@m15.local`)));
  });
  afterAll(async () => {
    await db?.$disconnect();
    if (storageDir) await rm(storageDir, { recursive: true, force: true });
  });

  it("ADMIN only", async () => {
    for (const a of [broker1, interp1, agency1]) expect(await code(T.opsTodo(a, db))).toBe("FORBIDDEN");
    const t = await todo();
    expect(t.reminderMinutes).toBeGreaterThan(0);
  });

  it("승인 대기: pending listing / content, and a published listing whose import must be reviewed again", async () => {
    const b = await todo();
    await db.listing.update({ where: { id: "seed_r1_prev" }, data: { importReview: "REQUIRED" } }); // hidden + REQUIRED
    const shop = await db.shopItem.findFirstOrThrow({ where: { status: "approved" } });
    await db.shopItem.update({ where: { id: shop.id }, data: { status: "pending" } });
    expect((await todo()).approvals).toBe(b.approvals + 2);
    await db.shopItem.update({ where: { id: shop.id }, data: { status: "approved" } });
    await db.listing.update({ where: { id: "seed_r1_prev" }, data: { importReview: "NONE" } });
    expect((await todo()).approvals).toBe(b.approvals);
  });

  it("미응답 문의: NEW without first contact, older than the reminder minutes", async () => {
    const b = await todo();
    const old = new Date(Date.now() - (b.reminderMinutes + 5) * 60_000);
    await newInquiry({ status: "NEW", firstResponseAt: null, createdAt: old });
    await newInquiry({ status: "NEW", firstResponseAt: null, createdAt: new Date() }); // not overdue yet
    await newInquiry({ status: "NEW", firstResponseAt: new Date(), createdAt: old }); // contacted
    expect((await todo()).inquiriesOverdue).toBe(b.inquiriesOverdue + 1);
  });

  it("계약 확인 대기 → 광고료 미수 (ad fee + VAT − paid) until fully paid", async () => {
    const b = await todo();
    const inq = await submitted();
    const t1 = await todo();
    expect(t1.contractsToConfirm).toBe(b.contractsToConfirm + 1);
    expect(t1.adFeeUnpaid).toEqual(b.adFeeUnpaid);
    await S.confirmContractSubmission(db, admin, inq, {});
    const t2 = await todo();
    expect(t2.contractsToConfirm).toBe(b.contractsToConfirm);
    expect(t2.adFeeUnpaid.count).toBe(b.adFeeUnpaid.count + 1);
    const due = t2.adFeeUnpaid.remaining - b.adFeeUnpaid.remaining;
    expect(due).toBeGreaterThanOrEqual(77_000); // + VAT
    const today = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
    await AF.recordAdFeeReceipt(db, admin, inq, { receivedOn: today, amount: 7_000, method: "TRANSFER" }, "ip");
    const t3 = await todo();
    expect(t3.adFeeUnpaid).toEqual({ count: b.adFeeUnpaid.count + 1, remaining: b.adFeeUnpaid.remaining + due - 7_000 });
    await AF.recordAdFeeReceipt(db, admin, inq, { receivedOn: today, amount: due - 7_000, method: "TRANSFER" }, "ip");
    expect((await todo()).adFeeUnpaid).toEqual(b.adFeeUnpaid);
  });

  it("여행사 수수료 미납: final bookings only; 기한 지남 after the due date", async () => {
    const b = await todo();
    const r = await INQ.submitInquiry(
      { wechatId: `wx_todo_${++seq}`, consent: true, kind: "TOUR", targetId: "seed_travel_1", date: futureDay(5), people: 2 },
      { visitorId: `todov_${seq}_${Date.now()}`, userId: null, ip: "8.8.8.8" },
      db,
    );
    const bk = await TB.createBooking(db, agency1, { inquiryId: r.inquiry.id, serviceDate: futureDay(5), people: 2, amount: 200_000, paymentReceivedOn: futureDay(0) }, "ip");
    expect((await todo()).travelCommission).toEqual(b.travelCommission); // 예약 확정 = provisional, not owed yet
    await db.travelBooking.update({ where: { id: bk.id }, data: { status: "COMPLETED", commissionDue: BigInt(20_000), dueDate: new Date(futureDay(3) + "T00:00:00Z") } });
    expect((await todo()).travelCommission).toEqual({ unpaid: b.travelCommission.unpaid + 1, overdue: b.travelCommission.overdue, unpaidAmount: b.travelCommission.unpaidAmount + 20_000 });
    await db.travelBooking.update({ where: { id: bk.id }, data: { dueDate: new Date(futureDay(-2) + "T00:00:00Z") } });
    expect((await todo()).travelCommission.overdue).toBe(b.travelCommission.overdue + 1);
  });

  it("지급할 정산: PENDING payouts of real-estate / commerce closings; paid ones drop out", async () => {
    const b = await todo();
    const sc = await db.settlementClosing.create({ data: { month: "2001-01", closedAt: new Date(), closedBy: admin.id } });
    const cc = await db.commerceClosing.create({ data: { month: "2001-01", closedAt: new Date(), closedBy: admin.id } });
    const base = { partyTypeId: "pt_platform", accountKind: "OFFICE" as const, accountId: broker1.officeId!, month: "2001-01", dueDate: new Date("2001-02-10T00:00:00Z") };
    const p1 = await db.payout.create({ data: { ...base, closingId: sc.id, total: BigInt(11_000) } });
    await db.payout.create({ data: { ...base, seq: 2, commerceClosingId: cc.id, total: BigInt(22_000) } });
    const t = await todo();
    expect(t.payouts.estate).toEqual({ count: b.payouts.estate.count + 1, amount: b.payouts.estate.amount + 11_000 });
    expect(t.payouts.commerce).toEqual({ count: b.payouts.commerce.count + 1, amount: b.payouts.commerce.amount + 22_000 });
    await db.payout.update({ where: { id: p1.id }, data: { status: "PAID", paidAt: new Date(), paidBy: admin.id, bankRef: "t" } });
    expect((await todo()).payouts.estate).toEqual(b.payouts.estate);
  });

  it("flags.stats follows the 통계 feature flag", async () => {
    await db.featureFlag.upsert({ where: { key: "stats" }, create: { key: "stats", enabled: false }, update: { enabled: false } });
    expect((await todo()).flags.stats).toBe(false);
    await db.featureFlag.update({ where: { key: "stats" }, data: { enabled: true } });
    expect((await todo()).flags.stats).toBe(true);
  });
});
