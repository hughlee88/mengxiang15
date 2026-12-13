/**
 * 여행사 수수료 나눠 내기 (owner decision 2026-12-13) — DB: receipts per booking (ADMIN), 미납 / 일부 입금 / 완납 derived by
 * triggers, Σ never above the commission (service + DB), wrong receipts cancelled with a reason, the agency locked once
 * anything is paid, list tabs + counts, 오늘 할 일 count / remaining amount, and the legacy carry-over of the migration
 * (20261230110000_travel_commission_receipts) replayed on a booking with an old single payment record.
 * THROWAWAY database only; skipped unless M15_TEST_DATABASE_URL is set. Booking dates are explicit (2027-05).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/server/errors";
import type { Actor } from "@/server/rbac/ownership";

vi.mock("next/server", async (orig) => {
  const m = await orig<typeof import("next/server")>();
  return { ...m, connection: async () => {}, after: (fn: () => unknown) => { void Promise.resolve().then(fn); } };
});

const URL = process.env.M15_TEST_DATABASE_URL;
const d = URL ? describe : describe.skip;
if (URL) process.env.DATABASE_URL = URL;

async function code(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    if (e instanceof ApiError) return e.code;
    if (e instanceof Error) return e.constructor.name + ":" + e.message.slice(0, 4000);
    throw e;
  }
}
const futureDay = (days: number) => new Date(Date.now() + 9 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
const at = (kst: string) => new Date(kst + "+09:00");
let vseq = 0;

d("travel commission receipts (partial payments) — DB", () => {
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let INQ: typeof import("@/server/inquiries/service");
  let TB: typeof import("@/server/travel/bookings");
  let admin: Actor, agency1: Actor;

  async function completedBooking(tag: string, serviceDate = "2027-05-10") {
    const r = await INQ.submitInquiry(
      { wechatId: `wx_tcr_${tag}`, consent: true, kind: "TOUR", targetId: "seed_travel_1", date: futureDay(5), people: 3 },
      { visitorId: `tcrv_${++vseq}_${Date.now()}`, userId: null, ip: "8.8.8.8" },
      db,
    );
    const b = await TB.createBooking(db, agency1, { inquiryId: r.inquiry.id, serviceDate, people: 3, amount: 300_000, paymentReceivedOn: "2027-05-01" }, "ip", at("2027-05-02T10:00:00"));
    return TB.changeBookingStatus(db, agency1, b.id, { to: "COMPLETED" }, "ip", at(`${serviceDate}T20:00:00`));
  }
  const receipt = (id: string, amount: number, receivedOn = "2027-05-11", actor: Actor = admin, kst = "2027-05-11T15:00:00") =>
    TB.recordCommissionReceipt(db, actor, id, { receivedOn, amount, method: "TRANSFER" }, "ip", at(kst));

  beforeAll(async () => {
    db = (await import("@/server/db")).getDb();
    INQ = await import("@/server/inquiries/service");
    TB = await import("@/server/travel/bookings");
    const u = async (email: string) => {
      const x = await db.user.findFirstOrThrow({ where: { email } });
      return { id: x.id, role: x.role, officeId: x.officeId, storeId: x.storeId, agencyId: x.agencyId, partnerId: x.partnerId } as Actor;
    };
    admin = await u("admin@m15.local");
    agency1 = await u("agency1@m15.local");
  });
  afterAll(async () => {
    await db?.$disconnect();
  });

  it("partial payments: 미납 → 일부 입금 → 완납; over-payment refused; the agency sees paid / remaining and is locked", async () => {
    const b = await completedBooking("p1");
    const due = b.commission.due;
    expect(due).toBeGreaterThan(1_000);
    expect(b.commission).toMatchObject({ payment: "UNPAID", paid: 0, remaining: due, receipts: [] });
    expect(await code(receipt(b.id, 1_000, "2027-05-11", agency1))).toBe("FORBIDDEN");
    expect(await code(receipt(b.id, 0))).toBe("AMOUNT_REQUIRED");
    expect(await code(receipt(b.id, due + 1))).toBe("AMOUNT_EXCEEDS_REMAINING");

    const p1 = await receipt(b.id, 1_000);
    expect(p1.commission).toMatchObject({ payment: "PARTIAL", state: "UNPAID", paid: 1_000, remaining: due - 1_000, paidInFullOn: null });
    expect(p1.can).toMatchObject({ recordReceipt: true, voidReceipt: true });
    // overdue after the due date even though part was paid
    expect((await TB.getBooking(db, admin, b.id, at("2027-05-12T10:00:00"))).commission.state).toBe("OVERDUE");
    expect(await code(receipt(b.id, due - 1_000 + 1, "2027-05-12", admin, "2027-05-12T10:00:00"))).toBe("AMOUNT_EXCEEDS_REMAINING");

    // agency: sees paid / remaining, cannot change the booking any more
    const ag = await TB.getBooking(db, agency1, b.id, at("2027-05-12T10:00:00"));
    expect(ag.commission).toMatchObject({ paid: 1_000, remaining: due - 1_000, payment: "PARTIAL" });
    expect(ag.locked).toBe(true);
    expect(await code(TB.updateBooking(db, agency1, b.id, { memo: "x" }, "ip", at("2027-05-12T10:00:00")))).toBe("COMMISSION_PAID_LOCKED");

    const full = await receipt(b.id, due - 1_000, "2027-05-13", admin, "2027-05-13T10:00:00");
    expect(full.commission).toMatchObject({ payment: "PAID", state: "PAID", paid: due, remaining: 0, paidInFullOn: "2027-05-13" });
    expect(full.commission.receipts.map((r) => [r.receivedOn, r.amount])).toEqual([["2027-05-11", 1_000], ["2027-05-13", due - 1_000]]);
    expect(full.can.recordReceipt).toBe(false);
    expect(await code(receipt(b.id, 1, "2027-05-13", admin, "2027-05-13T10:00:00"))).toBe("ALREADY_PAID_IN_FULL");
    const audits = await db.auditLog.findMany({ where: { targetId: b.id, action: "travel_booking.commission.received" }, orderBy: { at: "asc" } });
    expect(audits.map((a) => (a.after as { paidAfter: string | number }).paidAfter).map(Number)).toEqual([1_000, due]);

    // cancel a wrong receipt (reason, audited) → 일부 입금 again
    expect(await code(TB.voidCommissionReceipt(db, agency1, b.id, { receiptId: full.commission.receipts[0]!.id, reason: "잘못 기록" }))).toBe("FORBIDDEN");
    expect(await code(TB.voidCommissionReceipt(db, admin, b.id, { receiptId: "nope", reason: "잘못 기록" }))).toBe("RECEIPT_NOT_FOUND");
    expect(await code(TB.voidCommissionReceipt(db, admin, b.id, { receiptId: full.commission.receipts[0]!.id, reason: "" }))).not.toBeNull();
    const v = await TB.voidCommissionReceipt(db, admin, b.id, { receiptId: full.commission.receipts[0]!.id, reason: "다른 예약의 입금" }, "ip", at("2027-05-13T11:00:00"));
    expect(v.commission).toMatchObject({ payment: "PARTIAL", paid: due - 1_000, remaining: 1_000, paidInFullOn: null });
    expect(await db.auditLog.count({ where: { targetId: b.id, action: "travel_booking.commission.receipt_voided" } })).toBe(1);
  });

  it("DB guards: Σ ≤ commission, receipts immutable, final bookings only, derived columns not writable, commission not below paid", async () => {
    const b = await completedBooking("g1");
    const due = BigInt(b.commission.due);
    const row = (amount: bigint) => ({ bookingId: b.id, receivedOn: new Date("2027-05-11T00:00:00Z"), amount, method: "TRANSFER", recordedBy: admin.id });
    expect(await code(db.travelCommissionReceipt.create({ data: row(due + BigInt(1)) }))).toMatch(/TRAVEL_COMMISSION_OVERPAID/);
    const r = await db.travelCommissionReceipt.create({ data: row(due - BigInt(10)) });
    expect(await db.travelBooking.findUniqueOrThrow({ where: { id: b.id }, select: { commissionPaidTotal: true, commissionPaidInFullOn: true } })).toEqual({ commissionPaidTotal: due - BigInt(10), commissionPaidInFullOn: null });
    expect(await code(db.travelCommissionReceipt.create({ data: row(BigInt(11)) }))).toMatch(/TRAVEL_COMMISSION_OVERPAID/);
    expect(await code(db.travelCommissionReceipt.update({ where: { id: r.id }, data: { amount: BigInt(5) } }))).toMatch(/IMMUTABLE_TRAVEL_COMMISSION_RECEIPT/);
    expect(await code(db.travelCommissionReceipt.create({ data: { ...row(BigInt(0)) } }))).not.toBeNull();
    expect(await code(db.travelBooking.update({ where: { id: b.id }, data: { commissionPaidTotal: due } }))).toMatch(/TRAVEL_COMMISSION_DERIVED/);
    expect(await code(db.travelBooking.update({ where: { id: b.id }, data: { commissionDue: BigInt(5) } }))).toMatch(/COMMISSION_BELOW_PAID/);
    await db.travelCommissionReceipt.create({ data: row(BigInt(10)) });
    const paid = await db.travelBooking.findUniqueOrThrow({ where: { id: b.id } });
    expect([paid.commissionPaidTotal, paid.commissionPaidInFullOn?.toISOString().slice(0, 10)]).toEqual([due, "2027-05-11"]);
    // a higher commission (ADMIN correction) makes it 일부 입금 again; back to the old amount → 완납 again
    await db.travelBooking.update({ where: { id: b.id }, data: { commissionDue: due + BigInt(100) } });
    expect((await db.travelBooking.findUniqueOrThrow({ where: { id: b.id } })).commissionPaidInFullOn).toBeNull();
    await db.travelBooking.update({ where: { id: b.id }, data: { commissionDue: due } });
    expect((await db.travelBooking.findUniqueOrThrow({ where: { id: b.id } })).commissionPaidInFullOn).not.toBeNull();

    // service rule as well: a status change / correction that would bring the commission below Σ paid is refused
    expect(await code(TB.changeBookingStatus(db, admin, b.id, { to: "CONFIRMED", reason: "되돌림 시험" }, "ip", at("2027-05-14T10:00:00")))).toBeNull();
    expect(await code(TB.changeBookingStatus(db, admin, b.id, { to: "CANCELLED", reason: "전액 환불 시험", cancelledOn: "2027-05-01", refundOverride: { amount: 300_000, reason: "시험" } }, "ip", at("2027-05-14T10:00:00")))).toBe("COMMISSION_BELOW_PAID");

    // a booking still 예약 확정 takes no receipt (service + DB)
    const r2 = await INQ.submitInquiry(
      { wechatId: "wx_tcr_c1", consent: true, kind: "TOUR", targetId: "seed_travel_1", date: futureDay(5), people: 3 },
      { visitorId: `tcrv_${++vseq}_${Date.now()}`, userId: null, ip: "8.8.8.8" },
      db,
    );
    const c = await TB.createBooking(db, agency1, { inquiryId: r2.inquiry.id, serviceDate: "2027-05-20", people: 3, amount: 300_000, paymentReceivedOn: "2027-05-01" }, "ip", at("2027-05-02T10:00:00"));
    expect(await code(receipt(c.id, 100))).toBe("BOOKING_NOT_FINAL");
    expect(await code(db.travelCommissionReceipt.create({ data: { ...row(BigInt(100)), bookingId: c.id } }))).toMatch(/TRAVEL_COMMISSION_NOT_RECEIVABLE/);
  });

  it("list tabs (미납 / 일부 입금 / 완납) with counts, remaining totals; 오늘 할 일 counts bookings with something left", async () => {
    const { opsTodo } = await import("@/server/ops/todo");
    const now = at("2027-07-05T10:00:00");
    const before = await opsTodo(admin, db, now);
    const x = await completedBooking("t1", "2027-07-01");
    const y = await completedBooking("t2", "2027-07-01");
    const z = await completedBooking("t3", "2027-07-01");
    const due = x.commission.due;
    const t1 = await opsTodo(admin, db, now);
    expect(t1.travelCommission).toEqual({ unpaid: before.travelCommission.unpaid + 3, overdue: before.travelCommission.overdue + 3, unpaidAmount: before.travelCommission.unpaidAmount + 3 * due });
    await receipt(y.id, 2_000, "2027-07-03", admin, "2027-07-03T10:00:00");
    await receipt(z.id, due, "2027-07-04", admin, "2027-07-04T10:00:00");
    const t2 = await opsTodo(admin, db, now);
    // partly paid still counts (and is overdue); fully paid does not; the amount is what is left
    expect(t2.travelCommission).toEqual({ unpaid: before.travelCommission.unpaid + 2, overdue: before.travelCommission.overdue + 2, unpaidAmount: before.travelCommission.unpaidAmount + 2 * due - 2_000 });

    const list = (commission?: string) => TB.listBookings(db, admin, { month: "2027-07", ...(commission ? { commission } : {}) }, now);
    const all = await list();
    expect(all.counts).toMatchObject({ awaiting: 1, partial: 1, paid: 1, unpaid: 2, overdue: 2 });
    expect(all.totals).toMatchObject({ paid: due + 2_000, unpaid: 2 * due - 2_000, overdue: 2 * due - 2_000, unpaidCount: 2, partialCount: 1 });
    expect((await list("awaiting")).items.map((i) => i.id)).toEqual([x.id]);
    expect((await list("partial")).items.map((i) => i.id)).toEqual([y.id]);
    expect((await list("paid")).items.map((i) => i.id)).toEqual([z.id]);
    expect((await list("unpaid")).items.map((i) => i.id).sort()).toEqual([x.id, y.id].sort());
    // the agency's 내 정산 summary carries paid / remaining
    const own = (await TB.listBookings(db, agency1, { month: "2027-07" }, now)).totals;
    expect(own).toMatchObject({ paid: due + 2_000, unpaid: 2 * due - 2_000 });
  });

  it("migration carry-over: an old single payment record becomes one receipt (capped at the commission), idempotent", async () => {
    const sql = readFileSync(path.resolve(__dirname, "../../prisma/migrations/20261230110000_travel_commission_receipts/migration.sql"), "utf8");
    const block = sql.slice(sql.indexOf("INSERT INTO \"travel_commission_receipts\""), sql.indexOf("-- ── booking: the derived columns"));
    const statements = block.split(/;\s*\n/).map((x) => x.trim()).filter(Boolean);
    expect(statements.length).toBe(2);
    const replay = async () => {
      for (const st of statements) await db.$executeRawUnsafe(st);
    };

    const a = await completedBooking("m1");
    const b = await completedBooking("m2");
    const dueA = a.commission.due;
    const dueB = b.commission.due;
    // legacy: A paid in full on 2027-05-11 (old full-payment record); B recorded 1,000 more than its current commission
    await db.$executeRaw`UPDATE "travel_bookings" SET "commission_paid_on" = DATE '2027-05-11', "commission_paid_amount" = ${BigInt(dueA)}, "commission_paid_method" = 'TRANSFER', "commission_paid_ref" = '입금자 시험', "commission_paid_by" = ${admin.id}, "commission_paid_at" = TIMESTAMP '2027-05-11 03:00:00' WHERE "id" = ${a.id}`;
    await db.$executeRaw`UPDATE "travel_bookings" SET "commission_paid_on" = DATE '2027-05-12', "commission_paid_amount" = ${BigInt(dueB + 1_000)}, "commission_paid_method" = 'WIRE', "commission_paid_by" = ${admin.id}, "commission_paid_at" = TIMESTAMP '2027-05-12 03:00:00' WHERE "id" = ${b.id}`;
    await replay();
    await replay(); // idempotent

    const va = await TB.getBooking(db, admin, a.id, at("2027-05-20T10:00:00"));
    expect(va.commission).toMatchObject({ payment: "PAID", state: "PAID", paid: dueA, remaining: 0, paidInFullOn: "2027-05-11" });
    expect(va.commission.receipts).toEqual([
      expect.objectContaining({ id: `tcr_legacy_${a.id}`, receivedOn: "2027-05-11", amount: dueA, method: "TRANSFER", memo: expect.stringContaining("입금자 시험") }),
    ]);
    expect(va.locked).toBe(false); // ADMIN view
    expect((await TB.getBooking(db, agency1, a.id, at("2027-05-20T10:00:00"))).locked).toBe(true);
    const vb = await TB.getBooking(db, admin, b.id, at("2027-05-20T10:00:00"));
    expect(vb.commission).toMatchObject({ payment: "PAID", paid: dueB, paidInFullOn: "2027-05-12" });
    expect(vb.commission.receipts).toEqual([expect.objectContaining({ amount: dueB, method: "OTHER", memo: expect.stringContaining("이관") })]);
    // the legacy columns are kept untouched
    const legacyB = await db.travelBooking.findUniqueOrThrow({ where: { id: b.id } });
    expect(legacyB.commissionPaidAmount).toBe(BigInt(dueB + 1_000));
    expect(await db.travelCommissionReceipt.count({ where: { bookingId: { in: [a.id, b.id] } } })).toBe(2);
  });
});
