/**
 * 여행사 직접 수납 (owner decision 2026-12-09) — DB flow:
 * TOUR inquiry routed to the product's agency (INQ_TOUR_V1 to agency + ADMIN) → agency list / detail with contact
 * (PII-logged), agency B / shop inquiries invisible → reminder to agency + ADMIN → createOrder for agency travel refused →
 * booking (full prepayment) → complete → commission due service + 1 → ADMIN records the payment (receipts, 2026-12-13)
 * → agency locked, ADMIN correction with reason (audited; never below what was received) → no-show forfeit 50/50 + VAT → daily overdue job (once per day) → cancellation tiers / ADMIN
 * refund override → 결과 미입력 filter → agency 내 정산 commission totals.
 * THROWAWAY database only; skipped unless M15_TEST_DATABASE_URL is set. Booking dates are explicit (2027-03 … 2027-04).
 */
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/server/errors";
import type { Actor } from "@/server/rbac/ownership";

void NextRequest;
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
    if (e instanceof Error) return e.constructor.name + ":" + e.message.slice(0, 200);
    throw e;
  }
}
const futureDay = (days: number) => new Date(Date.now() + 9 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
const at = (kst: string) => new Date(kst + "+09:00");
let vseq = 0;

d("travel agency collects — DB", () => {
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let INQ: typeof import("@/server/inquiries/service");
  let TB: typeof import("@/server/travel/bookings");
  let O: typeof import("@/server/commerce/orders");
  let admin: Actor, agency1: Actor, agencyB: Actor;
  const inq: Record<string, string> = {};
  const bk: Record<string, string> = {};

  async function submitTour(tag: string, people = 3) {
    const r = await INQ.submitInquiry(
      { wechatId: `wx_tb_${tag}`, consent: true, kind: "TOUR", targetId: "seed_travel_1", date: futureDay(5), people },
      { visitorId: `tbv_${++vseq}_${Date.now()}`, userId: null, ip: "8.8.8.8" },
      db,
    );
    inq[tag] = r.inquiry.id;
    return r.inquiry.id;
  }
  const book = (actor: Actor, inquiryId: string, serviceDate: string, now: Date, extra: Record<string, unknown> = {}) =>
    TB.createBooking(db, actor, { inquiryId, serviceDate, people: 3, amount: 267_000, paymentReceivedOn: "2027-03-01", ...extra }, "ip", now);

  beforeAll(async () => {
    db = (await import("@/server/db")).getDb();
    INQ = await import("@/server/inquiries/service");
    TB = await import("@/server/travel/bookings");
    O = await import("@/server/commerce/orders");
    const u = async (email: string) => {
      const x = await db.user.findFirstOrThrow({ where: { email } });
      return { id: x.id, role: x.role, officeId: x.officeId, storeId: x.storeId, agencyId: x.agencyId, partnerId: x.partnerId } as Actor;
    };
    admin = await u("admin@m15.local");
    agency1 = await u("agency1@m15.local");
    const ag = await db.agency.create({ data: { name: "다른 여행사(시험)", active: true } });
    const ub = await db.user.create({ data: { role: "AGENCY", email: "tb-agency-b@m15.local", name: "다른 여행사 담당", agencyId: ag.id } });
    agencyB = { id: ub.id, role: "AGENCY", agencyId: ag.id };
    // fixture: amounts below are computed at a pinned 10% travel commission (the live default became 15% on
    // 2026-12-12 — migration travel_commission_15; w3-content-db checks the new template)
    const { putProductSplit: pinSplit } = await import("@/server/settlement/product-fee-splits");
    for (const id of ["seed_travel_1", "seed_travel_2"])
      await pinSplit(db, admin as never, "TRAVEL_PRODUCT", id, { rows: [{ partyTypeId: "pt_platform", mode: "PCT", valueBp: 1000 }, { partyTypeId: "pt_store", mode: "PCT", valueBp: 0 }], reason: "시험: 여행 수수료 10% 고정" });
  });
  afterAll(async () => {
    await db?.$disconnect();
  });

  it("settings + consent version from the migration", async () => {
    const { getSetting } = await import("@/server/settings");
    expect(await getSetting(db, "travel.booking.policy")).toEqual({
      tiers: [{ minDaysBefore: 3, refundBp: 10000 }, { minDaysBefore: 1, refundBp: 5000 }, { minDaysBefore: 0, refundBp: 0 }],
      forfeitPlatformBp: 5000,
    });
    expect(await getSetting(db, "travel.resultMissingDays")).toBe(3);
    // 2026-12-v2 (agency named in the TOUR consent) → 2026-12-v3 (per-kind consent texts, 2026-12-10)
    expect(await getSetting(db, "consent.currentVersion")).toBe("2026-12-v3");
  });

  it("TOUR inquiry is routed to the product's agency; INQ_TOUR_V1 to the agency and ADMIN, linking the inquiry", async () => {
    const id = await submitTour("t1");
    const row = await db.inquiry.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ agencyId: "seed_agency_1", consentVersion: "2026-12-v3", consentText: "tour_agency", status: "NEW" });
    // a stale form that showed the platform-tour consent (no agency) cannot be recorded as agreeing to the agency text
    const stale = await INQ.submitInquiry(
      { wechatId: "wx_tb_stale", consent: true, consentText: "tour_platform", kind: "TOUR", targetId: "seed_travel_1", date: futureDay(5), people: 3 },
      { visitorId: `tbv_stale_${Date.now()}`, userId: null, ip: "8.8.8.9" },
      db,
    ).catch((e: { code?: string; status?: number }) => e);
    expect(stale).toMatchObject({ status: 409, code: "CONSENT_TEXT_CHANGED" });
    const n = await db.notification.findMany({ where: { relatedId: id, template: "INQ_TOUR_V1" } });
    const who = new Set(n.map((x) => x.recipientUserId));
    expect(who.has(agency1.id)).toBe(true);
    expect(who.has(admin.id)).toBe(true);
    expect(who.has(agencyB.id)).toBe(false);
    expect(JSON.stringify(n[0]!.payload)).toContain(`/admin/inquiries/${id}`);
    expect(await db.notification.count({ where: { relatedId: id, template: "INQ_COMMERCE_V1" } })).toBe(0);
  });

  it("agency list / detail: own travel inquiries with contact (PII-logged); agency B and shop inquiries are invisible", async () => {
    const shop = await INQ.submitInquiry({ wechatId: "wx_tb_shop", consent: true, kind: "SHOP", targetId: "seed_shop_x3" }, { visitorId: `tbv_shop_${Date.now()}`, userId: null, ip: "8.8.8.8" }, db);
    const list = await INQ.listInquiries(agency1, INQ.parseListQuery(new URLSearchParams()), db);
    const ids = list.items.map((i) => i.id);
    expect(ids).toContain(inq.t1);
    expect(ids).not.toContain(shop.inquiry.id);
    expect(list.items.every((i) => i.kind === "TOUR")).toBe(true);
    expect(await code(INQ.listInquiries(agency1, INQ.parseListQuery(new URLSearchParams("agencyId=x")), db))).toBe("FORBIDDEN");

    const before = await db.piiAccessLog.count({ where: { targetId: inq.t1!, actorId: agency1.id } });
    const det = await INQ.getInquiry(agency1, inq.t1!, "ip", db);
    expect(det.wechatId).toBe("wx_tb_t1");
    const logs = await db.piiAccessLog.findMany({ where: { targetId: inq.t1!, actorId: agency1.id } });
    expect(logs.length).toBe(before + 1);
    expect(logs.at(-1)).toMatchObject({ actorRole: "AGENCY", targetType: "inquiry", purpose: "inquiry.detail" });

    expect(await code(INQ.getInquiry(agency1, shop.inquiry.id, "ip", db))).toBe("NOT_FOUND");
    expect(await code(INQ.getInquiry(agencyB, inq.t1!, "ip", db))).toBe("NOT_FOUND");
    expect((await INQ.listInquiries(agencyB, INQ.parseListQuery(new URLSearchParams()), db)).items).toEqual([]);
    expect(await db.piiAccessLog.count({ where: { targetId: inq.t1!, actorId: agencyB.id } })).toBe(0);
  });

  it("reminder: an unanswered travel inquiry re-notifies the agency and ADMIN (INQ_REMIND_V1)", async () => {
    const { runInquiryReminders } = await import("@/server/notify/service");
    await runInquiryReminders({ db, now: new Date(Date.now() + 6 * 3_600_000), limit: 1000, ignoreQuietHours: true });
    const who = new Set((await db.notification.findMany({ where: { relatedId: inq.t1!, template: "INQ_REMIND_V1" } })).map((x) => x.recipientUserId));
    expect(who.has(agency1.id) && who.has(admin.id)).toBe(true);
    expect(who.has(agencyB.id)).toBe(false);
  });

  it("platform orders for agency travel are refused (409, Korean message); legacy path stays for repair", async () => {
    const e = await O.createOrder(db, admin as never, { inquiryId: inq.t1!, qty: 3 }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ status: 409, code: "TRAVEL_AGENCY_COLLECTS" });
    expect((e as ApiError).message).toMatch(/여행사/);
    expect(await code(O.createOrder(db, admin as never, { kind: "TRAVEL", itemId: "seed_travel_1", qty: 2, serviceDate: "2027-03-10" }))).toBe("TRAVEL_AGENCY_COLLECTS");
  });

  it("agency status changes and notes on its inquiry", async () => {
    const r = await INQ.patchInquiry(agency1, inq.t1!, { status: "CONTACTED", staffMemo: "위챗으로 일정 확인 중", note: "상담 중" }, "ip", db);
    expect(r).toMatchObject({ status: "CONTACTED", staffMemo: "위챗으로 일정 확인 중" });
    expect(await code(INQ.patchInquiry(agency1, inq.t1!, { status: "CONTRACTED" }, "ip", db))).toBe("FORBIDDEN");
    expect(await code(INQ.patchInquiry(agencyB, inq.t1!, { staffMemo: "x" }, "ip", db))).toBe("NOT_FOUND");
  });

  it("booking: full prepayment required; agency B cannot record; one booking per inquiry; inquiry → CONTRACTED", async () => {
    const now = at("2027-03-02T10:00:00");
    expect(await code(book(agency1, inq.t1!, "2027-03-10", now, { amount: 0 }))).toBe("AMOUNT_REQUIRED");
    expect(await code(book(agency1, inq.t1!, "2027-03-10", now, { amount: undefined }))).not.toBeNull();
    expect(await code(book(agency1, inq.t1!, "2027-03-10", now, { paymentReceivedOn: "2027-03-03" }))).toBe("PAYMENT_DATE_IN_FUTURE");
    expect(await code(book(agencyB, inq.t1!, "2027-03-10", now))).toBe("NOT_FOUND");
    // live preview before saving: same fee split / VAT rule as the booking, nothing written, no zero rows (QR매장 0%)
    const { previewBookingCommission } = await import("@/server/travel/preview");
    const before = await db.travelBooking.count();
    const pv = await previewBookingCommission(db, agency1, { inquiryId: inq.t1!, people: 3, amount: "267000" }, now);
    expect(pv).toMatchObject({ amount: 267_000, commission: 26_700, vat: 2_670, due: 29_370, agencyNet: 237_630 });
    expect(pv.lines).toEqual([{ partyName: expect.any(String), mode: "PCT", valueBp: 1000, amount: 26_700, vatAmount: 2_670 }]);
    expect(await db.travelBooking.count()).toBe(before);
    expect(await code(previewBookingCommission(db, agencyB, { inquiryId: inq.t1!, people: 3, amount: 267_000 }, now))).toBe("NOT_FOUND");
    const b = await book(agency1, inq.t1!, "2027-03-10", now);
    bk.b1 = b.id;
    expect(b).toMatchObject({ status: "CONFIRMED", amount: 267_000, paymentReceivedOn: "2027-03-01", agency: { id: "seed_agency_1" }, locked: false });
    expect(b.bookingNo).toMatch(/^TB-\d+$/);
    expect(b.commission).toMatchObject({ basis: "FEE_SPLIT", due: 29_370, dueDate: "2027-03-11", state: "PROVISIONAL" });
    expect(b.commission.lines.every((l) => l.accountKind === null)).toBe(true); // other payees hidden from the agency
    expect(b.can).toMatchObject({ complete: false, noShow: false, cancel: true, recordReceipt: false, overrideRefund: false });
    expect(await code(book(agency1, inq.t1!, "2027-03-10", now))).toBe("BOOKING_EXISTS");
    expect((await db.inquiry.findUniqueOrThrow({ where: { id: inq.t1! } })).status).toBe("CONTRACTED");
    expect(await code(INQ.patchInquiry(agency1, inq.t1!, { status: "CLOSED" }, "ip", db))).toBeNull(); // 성사 안 됨 / 종료 allowed
    expect(await code(INQ.patchInquiry(agency1, inq.t1!, { status: "CONTACTED" }, "ip", db))).toBe("BOOKING_EXISTS");
    expect(await db.auditLog.count({ where: { targetType: "travel_booking", targetId: b.id, action: "travel_booking.create" } })).toBe(1);
    expect(await code(TB.getBooking(db, agencyB, b.id))).toBe("NOT_FOUND");
    // ADMIN sees payee accounts; DB constraint keeps refund ≤ amount
    expect(await code(db.travelBooking.update({ where: { id: b.id }, data: { refundAmount: BigInt(999_999), keptAmount: BigInt(-732_999) } }))).not.toBeNull();
  });

  it("complete → commission due service + 1 → ADMIN marks paid → agency locked; ADMIN correction needs a reason", async () => {
    expect(await code(TB.changeBookingStatus(db, agency1, bk.b1!, { to: "COMPLETED" }, "ip", at("2027-03-09T23:59:59")))).toBe("SERVICE_DATE_NOT_REACHED");
    const c = await TB.changeBookingStatus(db, agency1, bk.b1!, { to: "COMPLETED" }, "ip", at("2027-03-10T00:00:00"));
    expect(c).toMatchObject({ status: "COMPLETED", keptAmount: 267_000, commission: { basis: "FEE_SPLIT", due: 29_370, agencyNet: 237_630, dueDate: "2027-03-11" } });
    expect(c.can.recordReceipt).toBe(false);
    expect((await TB.getBooking(db, admin, bk.b1!, at("2027-03-12T09:00:00"))).commission.state).toBe("OVERDUE");
    expect((await TB.getBooking(db, admin, bk.b1!, at("2027-03-11T23:00:00"))).commission.state).toBe("UNPAID");

    const rc = (actor: Actor, body: Record<string, unknown>, kst = "2027-03-11T12:00:00") => TB.recordCommissionReceipt(db, actor, bk.b1!, body, "ip", at(kst));
    expect(await code(rc(agency1, { receivedOn: "2027-03-11", amount: 29_370, method: "TRANSFER" }))).toBe("FORBIDDEN");
    expect(await code(rc(admin, { receivedOn: "2027-03-11", amount: 29_371, method: "TRANSFER" }))).toBe("AMOUNT_EXCEEDS_REMAINING");
    expect(await code(rc(admin, { receivedOn: "2027-03-12", amount: 100, method: "TRANSFER" }))).toBe("RECEIVED_DATE_IN_FUTURE");
    const p = await rc(admin, { receivedOn: "2027-03-11", amount: 29_370, method: "TRANSFER", memo: "입금자 드림여행사" });
    expect(p.commission).toMatchObject({ state: "PAID", payment: "PAID", paid: 29_370, remaining: 0, paidInFullOn: "2027-03-11" });
    expect(p.commission.receipts).toMatchObject([{ receivedOn: "2027-03-11", amount: 29_370, method: "TRANSFER", memo: "입금자 드림여행사" }]);
    expect(await code(rc(admin, { receivedOn: "2027-03-11", amount: 1, method: "TRANSFER" }))).toBe("ALREADY_PAID_IN_FULL");

    const ag = await TB.getBooking(db, agency1, bk.b1!, at("2027-03-12T09:00:00"));
    expect(ag.locked).toBe(true);
    expect(ag.can).toMatchObject({ edit: false, cancel: false });
    expect(await code(TB.updateBooking(db, agency1, bk.b1!, { memo: "수정" }, "ip", at("2027-03-12T09:00:00")))).toBe("COMMISSION_PAID_LOCKED");
    expect(await code(TB.changeBookingStatus(db, agency1, bk.b1!, { to: "NO_SHOW" }, "ip", at("2027-03-12T09:00:00")))).toBe("COMMISSION_PAID_LOCKED");

    expect(await code(TB.updateBooking(db, admin, bk.b1!, { people: 2, amount: 178_000 }, "ip", at("2027-03-12T09:00:00")))).toBe("REASON_REQUIRED");
    // the commission can never drop below what was received: cancel the wrong receipt first, then record again
    expect(await code(TB.updateBooking(db, admin, bk.b1!, { people: 2, amount: 178_000, reason: "여행사 요청: 실제 인원 2명" }, "ip", at("2027-03-12T09:00:00")))).toBe("COMMISSION_BELOW_PAID");
    await TB.voidCommissionReceipt(db, admin, bk.b1!, { receiptId: p.commission.receipts[0]!.id, reason: "인원 정정 후 다시 기록" }, "ip", at("2027-03-12T09:00:00"));
    const fix = await TB.updateBooking(db, admin, bk.b1!, { people: 2, amount: 178_000, reason: "여행사 요청: 실제 인원 2명" }, "ip", at("2027-03-12T09:00:00"));
    expect(fix.commission).toMatchObject({ due: 19_580, paid: 0, payment: "UNPAID", state: "OVERDUE" });
    const again = await rc(admin, { receivedOn: "2027-03-11", amount: 19_580, method: "TRANSFER" }, "2027-03-12T09:05:00");
    expect(again.commission).toMatchObject({ payment: "PAID", state: "PAID", paid: 19_580, remaining: 0 });
    const audit = await db.auditLog.findFirstOrThrow({ where: { targetId: bk.b1!, action: "travel_booking.update" } });
    expect(audit).toMatchObject({ actorRole: "ADMIN" });
    expect((audit.after as Record<string, unknown>).reason).toBe("여행사 요청: 실제 인원 2명");
    expect(again.history.map((h) => h.action)).toEqual([
      "travel_booking.create", "travel_booking.status.completed", "travel_booking.commission.received", "travel_booking.commission.receipt_voided", "travel_booking.update", "travel_booking.commission.received",
    ]);
    expect(again.history.find((h) => h.action === "travel_booking.commission.receipt_voided")).toMatchObject({ reason: "인원 정정 후 다시 기록" });
  });

  it("no-show: forfeit 50/50 + VAT on the platform share; daily overdue job notifies agency + ADMIN once per day", async () => {
    const id = await submitTour("t2");
    const b = await book(agency1, id, "2027-03-10", at("2027-03-02T10:00:00"));
    bk.b2 = b.id;
    const ns = await TB.changeBookingStatus(db, agency1, b.id, { to: "NO_SHOW" }, "ip", at("2027-03-10T20:00:00"));
    expect(ns).toMatchObject({ status: "NO_SHOW", refundAmount: 0, keptAmount: 267_000 });
    expect(ns.commission).toMatchObject({ basis: "FORFEIT", due: 146_850, agencyNet: 120_150, dueDate: "2027-03-11" });
    expect(ns.commission.lines.filter((l) => !l.agency).map((l) => [l.partyCode, l.amount, l.vatAmount])).toEqual([["PLATFORM", 133_500, 13_350]]);

    const job = async (kst: string) => (await TB.runTravelCommissionOverdue({ db, now: at(kst) })).notified;
    const count = () => db.notification.count({ where: { relatedId: b.id, template: "TRAVEL_COMMISSION_OVERDUE_V1" } });
    expect(await job("2027-03-11T23:59:00")).toBe(0); // due date itself is not overdue
    expect(await job("2027-03-12T09:00:00")).toBe(1); // only b2 (b1 is paid)
    const n = await db.notification.findMany({ where: { relatedId: b.id, template: "TRAVEL_COMMISSION_OVERDUE_V1" } });
    const who = new Set(n.map((x) => x.recipientUserId));
    expect(who.has(agency1.id) && who.has(admin.id) && !who.has(agencyB.id)).toBe(true);
    expect(JSON.stringify(n[0]!.payload)).toContain(`/admin/travel-bookings/${b.id}`);
    const c1 = await count();
    expect(await job("2027-03-12T18:00:00")).toBe(0); // same KST day
    expect(await count()).toBe(c1);
    expect(await job("2027-03-13T09:00:00")).toBe(1); // next day: again
    expect(await count()).toBe(c1 * 2);

    const list = await TB.listBookings(db, admin, { commission: "overdue" }, at("2027-03-13T09:00:00"));
    expect(list.items.map((i) => i.id)).toEqual([b.id]);
    expect(list.totals).toMatchObject({ overdue: 146_850, overdueCount: 1 });
    expect((await TB.listBookings(db, admin, { agencyId: "seed_agency_1", month: "2027-03" }, at("2027-03-13T09:00:00"))).items.length).toBe(2);
    expect(await code(TB.listBookings(db, agency1, { agencyId: "seed_agency_1" }))).toBe("FORBIDDEN");
    expect((await TB.listBookings(db, agencyB, {}, at("2027-03-13T09:00:00"))).items).toEqual([]);
    // partly paid → still overdue (the notice states what is left); fully paid → no more notices
    await TB.recordCommissionReceipt(db, admin, b.id, { receivedOn: "2027-03-13", amount: 100_000, method: "TRANSFER" }, "ip", at("2027-03-13T10:00:00"));
    expect(await job("2027-03-14T09:00:00")).toBe(1);
    const last = await db.notification.findFirstOrThrow({ where: { relatedId: b.id, template: "TRAVEL_COMMISSION_OVERDUE_V1", recipientUserId: admin.id }, orderBy: { createdAt: "desc" } });
    expect(JSON.stringify(last.payload)).toContain("남은 46,850원");
    await TB.recordCommissionReceipt(db, admin, b.id, { receivedOn: "2027-03-14", amount: 46_850, method: "CASH" }, "ip", at("2027-03-14T10:00:00"));
    expect(await job("2027-03-15T09:00:00")).toBe(0);
  });

  it("cancellation tiers from the KST cancellation date; ADMIN refund override with reason (audited); full refund → nothing due", async () => {
    const id3 = await submitTour("t3");
    const b3 = await book(agency1, id3, "2027-04-20", at("2027-03-02T10:00:00"));
    expect(await code(TB.changeBookingStatus(db, agency1, b3.id, { to: "CANCELLED" }, "ip", at("2027-04-18T10:00:00")))).toBe("REASON_REQUIRED");
    expect(await code(TB.changeBookingStatus(db, agency1, b3.id, { to: "CANCELLED", reason: "고객 사정", cancelledOn: "2027-04-19" }, "ip", at("2027-04-18T10:00:00")))).toBe("CANCEL_DATE_IN_FUTURE");
    expect(await code(TB.changeBookingStatus(db, agency1, b3.id, { to: "CANCELLED", reason: "고객 사정", refundOverride: { amount: 267_000, reason: "예외" } }, "ip", at("2027-04-18T10:00:00")))).toBe("FORBIDDEN");
    // 2027-04-17 23:59:59 KST → D-3 (full refund) / 2027-04-18 00:00 KST → D-2 (50%): the default date is today in KST
    const c = await TB.changeBookingStatus(db, agency1, b3.id, { to: "CANCELLED", reason: "고객 사정" }, "ip", new Date("2027-04-17T15:00:00Z"));
    expect(c).toMatchObject({ status: "CANCELLED", cancelledOn: "2027-04-18", refundAmount: 133_500, keptAmount: 133_500, commission: { basis: "FORFEIT", due: 73_425, agencyNet: 60_075, dueDate: "2027-04-19" } });
    expect(await code(TB.changeBookingStatus(db, agency1, b3.id, { to: "CONFIRMED", reason: "되돌리기" }, "ip", at("2027-04-18T10:00:00")))).toBe("FORBIDDEN");
    await TB.changeBookingStatus(db, admin, b3.id, { to: "CONFIRMED", reason: "환불액 정정 위해 되돌림" }, "ip", at("2027-04-18T10:00:00"));
    const o = await TB.changeBookingStatus(db, admin, b3.id, { to: "CANCELLED", reason: "고객 사정", cancelledOn: "2027-04-18", refundOverride: { amount: 200_000, reason: "기상 악화로 여행사와 합의" } }, "ip", at("2027-04-18T11:00:00"));
    expect(o).toMatchObject({ refundAmount: 200_000, keptAmount: 67_000, refundOverrideReason: "기상 악화로 여행사와 합의", commission: { due: 36_850 } });
    const a = await db.auditLog.findFirstOrThrow({ where: { targetId: b3.id, action: "travel_booking.status.cancelled", actorRole: "ADMIN" } });
    expect(JSON.stringify(a.after)).toContain("기상 악화로 여행사와 합의");

    const id4 = await submitTour("t4");
    const b4 = await book(agency1, id4, "2027-04-20", at("2027-03-02T10:00:00"));
    const f = await TB.changeBookingStatus(db, agency1, b4.id, { to: "CANCELLED", reason: "고객 사정" }, "ip", new Date("2027-04-17T14:59:59Z")); // 2027-04-17 23:59:59 KST
    expect(f).toMatchObject({ cancelledOn: "2027-04-17", refundAmount: 267_000, keptAmount: 0, commission: { basis: "NONE", due: 0, state: "NONE" } });
    expect(await code(TB.recordCommissionReceipt(db, admin, b4.id, { receivedOn: "2027-04-18", amount: 1, method: "TRANSFER" }, "ip", at("2027-04-18T10:00:00")))).toBe("NOTHING_DUE");
    // after the service date a cancellation is refused (record a no-show instead)
    const id5 = await submitTour("t5x");
    const b5 = await book(agency1, id5, "2027-04-20", at("2027-03-02T10:00:00"));
    expect(await code(TB.changeBookingStatus(db, agency1, b5.id, { to: "CANCELLED", reason: "늦은 취소" }, "ip", at("2027-04-21T10:00:00")))).toBe("CANCEL_AFTER_SERVICE");
    const sameDay = await TB.changeBookingStatus(db, agency1, b5.id, { to: "CANCELLED", reason: "당일 취소" }, "ip", at("2027-04-20T08:00:00"));
    expect(sameDay).toMatchObject({ refundAmount: 0, keptAmount: 267_000, commission: { due: 146_850, dueDate: "2027-04-21" } });
  });

  it("결과 미입력: routed travel inquiry without a booking after the travel date + N days (ADMIN filter)", async () => {
    const id = await submitTour("t6");
    await INQ.patchInquiry(agency1, id, { status: "CONTACTED" }, "ip", db);
    const q = INQ.parseListQuery(new URLSearchParams("resultMissing=1&take=200"));
    const soon = await INQ.listInquiries(admin, q, db, new Date());
    expect(soon.items.map((i) => i.id)).not.toContain(id);
    const later = await INQ.listInquiries(admin, q, db, new Date(Date.now() + 30 * 86_400_000));
    const ids = later.items.map((i) => i.id);
    expect(ids).toContain(id);
    expect(ids).not.toContain(inq.t3); // has a booking
    expect(later.items.find((i) => i.id === id)).toMatchObject({ resultMissing: true });
    expect(later.resultMissingDays).toBe(3);
  });

  it("agency 내 정산 shows the travel commission totals and links the booking view", async () => {
    const { supplierOwnSettlement } = await import("@/server/commerce/own");
    const r = (await supplierOwnSettlement(db, agency1, {}, at("2027-04-25T10:00:00"))) as { travelCommission?: { link: string; count: number; overdueCount: number } | null };
    expect(r.travelCommission).toMatchObject({ link: "/admin/travel-bookings" });
    expect(r.travelCommission!.count).toBeGreaterThanOrEqual(5);
  });

  it("platform revenue: agency-booking commission (VAT excluded) by service / cancellation month, final bookings only", async () => {
    const m = await TB.travelCommissionByMonth(db, "2027-03", "2027-04");
    // March: completed (ADMIN-corrected to 178,000) × 10% = 17,800 + no-show forfeit 267,000 × 50% = 133,500
    expect(m.get("2027-03")).toEqual({ commission: BigInt(151_300), vat: BigInt(15_130), count: 2 });
    // April: cancellations 67,000 × 50% = 33,500 and 267,000 × 50% = 133,500 (full refund → nothing, not counted)
    expect(m.get("2027-04")).toEqual({ commission: BigInt(167_000), vat: BigInt(16_700), count: 2 });
    const { commerceMonthOverview } = await import("@/server/commerce/settlement");
    const ov = await commerceMonthOverview(db, { month: "2027-03" }, at("2027-04-25T10:00:00"));
    expect(ov.revenue).toMatchObject({ travelCommission: 151_300, travelBookings: 2 });
  });

  it("2026-12-10: CONFIRMED after the service date → 결과 입력 필요 (daily, agency + ADMIN), never 수수료 연체; totals keep it provisional", async () => {
    const id = await submitTour("t7");
    const b = await book(agency1, id, "2027-06-10", at("2027-06-01T10:00:00"), { paymentReceivedOn: "2027-06-01" });
    const due = b.commission.due;
    expect(due).toBeGreaterThan(0);
    const resultJob = async (kst: string) => TB.runTravelResultNeeded({ db, now: at(kst) });
    const overdueJob = async (kst: string) => TB.runTravelCommissionOverdue({ db, now: at(kst) });
    const count = (template: string) => db.notification.count({ where: { relatedId: b.id, template } });

    // service date itself: not yet
    await resultJob("2027-06-10T23:59:00");
    expect(await count("TRAVEL_RESULT_NEEDED_V1")).toBe(0);
    // service date + 1: notice to the agency + ADMIN (no customer data); never the overdue notice
    await resultJob("2027-06-11T09:00:00");
    const n = await db.notification.findMany({ where: { relatedId: b.id, template: "TRAVEL_RESULT_NEEDED_V1" } });
    const who = new Set(n.map((x) => x.recipientUserId));
    expect(who.has(agency1.id) && who.has(admin.id) && !who.has(agencyB.id)).toBe(true);
    expect(n[0]!.payload).toMatchObject({ 예약번호: b.bookingNo, 이용일: "2027-06-10" });
    expect(JSON.stringify(n.map((x) => x.payload))).toContain(`/admin/travel-bookings/${b.id}`);
    expect(JSON.stringify(n.map((x) => x.payload))).not.toMatch(/wx_tb_t7/);
    const c1 = n.length;
    await resultJob("2027-06-11T20:00:00"); // same KST day → nothing new
    expect(await count("TRAVEL_RESULT_NEEDED_V1")).toBe(c1);
    await Promise.all([resultJob("2027-06-12T09:00:00"), resultJob("2027-06-12T09:00:01")]); // parallel workers: one claim
    expect(await count("TRAVEL_RESULT_NEEDED_V1")).toBe(c1 * 2);
    await overdueJob("2027-06-20T09:00:00");
    expect(await count("TRAVEL_COMMISSION_OVERDUE_V1")).toBe(0);

    // views / totals: provisional, not unpaid / overdue
    const v = await TB.getBooking(db, agency1, b.id, at("2027-06-12T10:00:00"));
    expect([v.commission.state, v.resultNeeded]).toEqual(["PROVISIONAL", true]);
    const list = (q: Record<string, string>) => TB.listBookings(db, admin, { agencyId: "seed_agency_1", month: "2027-06", ...q }, at("2027-06-20T10:00:00"));
    const all = await list({});
    expect(all.totals).toMatchObject({ commissionDue: 0, unpaid: 0, overdue: 0, overdueCount: 0, provisional: due, provisionalCount: 1, resultNeededCount: 1 });
    expect((await list({ commission: "overdue" })).items.map((i) => i.id)).not.toContain(b.id);
    expect((await list({ commission: "unpaid" })).items.map((i) => i.id)).not.toContain(b.id);
    expect((await list({ commission: "provisional" })).items.map((i) => i.id)).toEqual([b.id]);
    const own = (await TB.listBookings(db, agency1, {}, at("2027-06-20T10:00:00"))).totals;
    expect(own.provisionalCount).toBeGreaterThanOrEqual(1);

    // result recorded → no more 결과 입력 필요; the commission is now final and (past its due date) overdue
    await TB.changeBookingStatus(db, agency1, b.id, { to: "COMPLETED" }, "ip", at("2027-06-20T10:00:00"));
    await resultJob("2027-06-21T09:00:00");
    expect(await count("TRAVEL_RESULT_NEEDED_V1")).toBe(c1 * 2);
    await overdueJob("2027-06-21T09:00:00");
    expect(await count("TRAVEL_COMMISSION_OVERDUE_V1")).toBeGreaterThan(0);
    const after = await list({});
    expect(after.totals).toMatchObject({ commissionDue: due, unpaid: due, overdue: due, overdueCount: 1, provisional: 0, provisionalCount: 0, resultNeededCount: 0 });
  });
});
