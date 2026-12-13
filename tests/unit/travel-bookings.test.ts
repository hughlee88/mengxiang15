/**
 * 여행사 직접 수납 예약 (owner decisions 2026-12-09) — pure rules, no database:
 *  - refund tiers by KST calendar days (D-3 or earlier 100%, D-2 / D-1 50%, same day 0%, no-show 0%), KST midnight edges
 *  - commission: completed → product fee split of the full price (platform 10% + VAT, QR store 0%); cancellation /
 *    no-show → forfeit split platform 50% (+ VAT on the platform share) / agency 50%; full refund → nothing due
 *  - due date: service date + 1 (completed / no-show / confirmed), cancellation date + 1, month / year boundaries
 *  - commission state (overdue strictly after the due date), customer policy text, settings validation, RBAC scopes
 */
import { describe, expect, it } from "vitest";
import type { CommerceSnapshot } from "@/server/commerce/split";
import {
  addDaysYmd, bookingQty, cancellationRefund, commissionDueDate, commissionPayment, commissionState, computeBookingCommission, daysBetween, kstYmd, policyLines, refundTierFor, resultNeeded,
  type TravelPolicy,
} from "@/server/travel/policy";
import { parseSettingValue } from "@/server/settings";
import { can, ACTIONS, type Role } from "@/server/rbac/permissions";
import { bookingScope, canAccessInquiry, inquiryScope, type Actor } from "@/server/rbac/ownership";
import { checkTransition } from "@/server/inquiries/rules";
import { resultMissingOf } from "@/server/inquiries/service";

const n = (x: number) => BigInt(x);
/** initial setting travel.booking.policy (migration travel_agency_bookings) */
const POLICY: TravelPolicy = { tiers: [{ minDaysBefore: 3, refundBp: 10000 }, { minDaysBefore: 1, refundBp: 5000 }, { minDaysBefore: 0, refundBp: 0 }], forfeitPlatformBp: 5000 };

function snap(rows: CommerceSnapshot["rows"], vatBp = 1000): CommerceSnapshot {
  return {
    snapshotAt: "", versionId: "v", ownerType: "TRAVEL_PRODUCT", ownerId: "tp", version: 1, effectiveFrom: "", vatBp, rows,
    partyTypes: {
      pt_platform: { code: "PLATFORM", nameKo: "플랫폼", resolver: "PLATFORM", vatOnFee: true },
      pt_store: { code: "STORE", nameKo: "QR매장", resolver: "ATTRIBUTED_STORE", vatOnFee: false },
      pt_supplier: { code: "SUPPLIER", nameKo: "판매자·여행사·광고주", resolver: "PRODUCT_SUPPLIER", vatOnFee: false },
    },
    rounding: { mode: "FLOOR", unit: 1 }, supplierPartyTypeId: "pt_supplier", supplier: { accountKind: "AGENCY", accountId: "ag1" },
    payees: rows.map((r) => (r.partyTypeId === "pt_store" ? { accountKind: "STORE", accountId: "store1" } : { accountKind: null, accountId: null })),
    unresolvedShareTo: "REMAINDER_PARTY",
  };
}
/** current TRAVEL template: platform 10% PCT (+ VAT on fee), QR store 0% */
const TRAVEL = snap([
  { partyTypeId: "pt_platform", accountKind: null, accountId: null, mode: "PCT", valueBp: 1000, amountWon: null },
  { partyTypeId: "pt_store", accountKind: null, accountId: null, mode: "PCT", valueBp: 0, amountWon: null },
]);
const owed = (r: ReturnType<typeof computeBookingCommission>) => r.lines.filter((l) => !l.agency).map((l) => [l.partyCode, Number(l.amount), Number(l.vatAmount)]);

describe("cancellation refund tiers (KST calendar days)", () => {
  const service = "2026-12-20";
  const amount = n(267_000);
  it.each([
    ["2026-12-10", 10, 10000, 267_000, 0],
    ["2026-12-16", 4, 10000, 267_000, 0],
    ["2026-12-17", 3, 10000, 267_000, 0], // D-3 → full refund
    ["2026-12-18", 2, 5000, 133_500, 133_500], // D-2 → 50% (no gap)
    ["2026-12-19", 1, 5000, 133_500, 133_500], // D-1 → 50%
    ["2026-12-20", 0, 0, 0, 267_000], // same day → nothing refunded
  ])("cancelled %s → D-%i refund %i bp", (cancel, days, bp, refund, kept) => {
    expect(cancellationRefund(POLICY, amount, cancel, service)).toEqual({ daysBefore: days, refundBp: bp, refund: n(refund), kept: n(kept) });
  });
  it("cancellation after the service date is not a cancellation (no-show)", () => {
    expect(() => cancellationRefund(POLICY, amount, "2026-12-21", service)).toThrow("CANCEL_AFTER_SERVICE");
  });
  it("refund rounds up to the won (customer-favourable), kept rounds down", () => {
    expect(cancellationRefund(POLICY, n(99_999), "2026-12-19", service)).toMatchObject({ refund: n(50_000), kept: n(49_999) });
  });
  it("KST midnight edges: the KST calendar date of the cancellation instant decides the tier", () => {
    // 2026-12-16 23:59:59 KST = D-4, 2026-12-17 00:00 KST = D-3 (both full refund); 2026-12-17 23:59:59 KST = D-3,
    // 2026-12-18 00:00 KST = D-2 (50%); 2026-12-19 23:59:59 KST = D-1 (50%), 2026-12-20 00:00 KST = D-day (0%)
    const at = (isoUtc: string) => cancellationRefund(POLICY, amount, kstYmd(new Date(isoUtc)), service);
    expect(at("2026-12-16T14:59:59Z")).toMatchObject({ daysBefore: 4, refundBp: 10000 });
    expect(at("2026-12-16T15:00:00Z")).toMatchObject({ daysBefore: 3, refundBp: 10000 });
    expect(at("2026-12-17T14:59:59Z")).toMatchObject({ daysBefore: 3, refundBp: 10000 });
    expect(at("2026-12-17T15:00:00Z")).toMatchObject({ daysBefore: 2, refundBp: 5000 });
    expect(at("2026-12-19T14:59:59Z")).toMatchObject({ daysBefore: 1, refundBp: 5000 });
    expect(at("2026-12-19T15:00:00Z")).toMatchObject({ daysBefore: 0, refundBp: 0, refund: n(0) });
    expect(kstYmd(new Date("2026-12-31T15:00:00Z"))).toBe("2027-01-01");
  });
  it("tier lookup is data-driven (thresholds live in the setting)", () => {
    const p: TravelPolicy = { tiers: [{ minDaysBefore: 7, refundBp: 10000 }, { minDaysBefore: 0, refundBp: 2000 }], forfeitPlatformBp: 3000 };
    expect(refundTierFor(p, 7).refundBp).toBe(10000);
    expect(refundTierFor(p, 6).refundBp).toBe(2000);
    expect(() => refundTierFor(p, -1)).toThrow();
  });
});

describe("commission", () => {
  it("completed trip: product fee split of the full price — platform 10% + VAT 10%, QR store 0%", () => {
    const r = computeBookingCommission(TRAVEL, "COMPLETED", n(267_000), 3, 5000, "ag1");
    expect(r.basis).toBe("FEE_SPLIT");
    expect(owed(r)).toEqual([["PLATFORM", 26_700, 2_670], ["STORE", 0, 0]]);
    expect([r.due, r.agencyNet]).toEqual([n(29_370), n(237_630)]);
  });
  it("another party's share (QR store 5%) is owed too — the platform pays it on", () => {
    const s = snap([
      { partyTypeId: "pt_platform", accountKind: null, accountId: null, mode: "PCT", valueBp: 1000, amountWon: null },
      { partyTypeId: "pt_store", accountKind: null, accountId: null, mode: "PCT", valueBp: 500, amountWon: null },
    ]);
    const r = computeBookingCommission(s, "COMPLETED", n(100_000), 2, 5000, "ag1");
    expect(owed(r)).toEqual([["PLATFORM", 10_000, 1_000], ["STORE", 5_000, 0]]);
    expect(r.due).toBe(n(16_000));
  });
  it("FIXED rows count people for per-person products", () => {
    const s = snap([{ partyTypeId: "pt_platform", accountKind: null, accountId: null, mode: "FIXED", valueBp: null, amountWon: 5_000 }]);
    expect(computeBookingCommission(s, "COMPLETED", n(200_000), bookingQty("per_person", 3), 5000, "ag1").due).toBe(n(16_500));
    expect(computeBookingCommission(s, "COMPLETED", n(200_000), bookingQty("per_group", 3), 5000, "ag1").due).toBe(n(5_500));
  });
  it("cancellation D-2 / D-1: forfeit split platform 50% + VAT on that share, agency the rest (QR store row ignored)", () => {
    const kept = cancellationRefund(POLICY, n(267_000), "2026-12-18", "2026-12-20").kept; // 133,500
    const r = computeBookingCommission(TRAVEL, "CANCELLED", kept, 3, POLICY.forfeitPlatformBp, "ag1");
    expect(r.basis).toBe("FORFEIT");
    expect(owed(r)).toEqual([["PLATFORM", 66_750, 6_675]]);
    expect([r.due, r.agencyNet]).toEqual([n(73_425), n(60_075)]);
  });
  it("same-day cancellation and no-show: the whole price is forfeited → 50/50 + VAT", () => {
    for (const st of ["CANCELLED", "NO_SHOW"] as const) {
      const r = computeBookingCommission(TRAVEL, st, n(267_000), 3, 5000, "ag1");
      expect(owed(r)).toEqual([["PLATFORM", 133_500, 13_350]]);
      expect(r.due).toBe(n(146_850));
    }
  });
  it("odd forfeit amounts: platform share and VAT floor (commerce.rounding), agency keeps the rest", () => {
    const r = computeBookingCommission(TRAVEL, "NO_SHOW", n(99_999), 1, 5000, "ag1");
    expect(owed(r)).toEqual([["PLATFORM", 49_999, 4_999]]);
    expect(r.agencyNet).toBe(n(45_001));
  });
  it("forfeit share + VAT is capped at the kept amount (100% platform share)", () => {
    const r = computeBookingCommission(TRAVEL, "NO_SHOW", n(11_000), 1, 10000, "ag1");
    expect(r.due).toBe(n(11_000));
    expect(r.lines[0]!.capped).toBe(true);
  });
  it("full refund → nothing kept, nothing due", () => {
    const kept = cancellationRefund(POLICY, n(267_000), "2026-12-17", "2026-12-20").kept;
    expect(computeBookingCommission(TRAVEL, "CANCELLED", kept, 3, 5000, "ag1")).toEqual({ basis: "NONE", base: n(0), lines: [], due: n(0), agencyNet: n(0) });
  });
});

describe("due date and commission state", () => {
  it("service date + 1 for completed / no-show / confirmed; cancellation date + 1; month and year boundaries", () => {
    expect(commissionDueDate("COMPLETED", "2026-12-20")).toBe("2026-12-21");
    expect(commissionDueDate("NO_SHOW", "2026-12-31")).toBe("2027-01-01");
    expect(commissionDueDate("CONFIRMED", "2027-02-28")).toBe("2027-03-01");
    expect(commissionDueDate("CANCELLED", "2026-12-20", "2026-12-18")).toBe("2026-12-19");
    expect(commissionDueDate("CANCELLED", "2026-12-20", "2026-12-20")).toBe("2026-12-21");
    expect(() => commissionDueDate("CANCELLED", "2026-12-20")).toThrow();
    expect(addDaysYmd("2028-02-28", 1)).toBe("2028-02-29");
    expect(daysBetween("2026-12-31", "2027-01-03")).toBe(3);
  });
  it("overdue only strictly after the due date; nothing owed → NONE; paid wins", () => {
    expect(commissionState({ status: "COMPLETED", due: n(100), paid: n(0), dueDate: "2026-12-21", today: "2026-12-21" })).toBe("UNPAID");
    expect(commissionState({ status: "COMPLETED", due: n(100), paid: n(0), dueDate: "2026-12-21", today: "2026-12-22" })).toBe("OVERDUE");
    expect(commissionState({ status: "NO_SHOW", due: n(100), paid: n(0), dueDate: "2026-12-21", today: "2026-12-22" })).toBe("OVERDUE");
    expect(commissionState({ status: "CANCELLED", due: n(100), paid: n(0), dueDate: "2026-12-21", today: "2026-12-22" })).toBe("OVERDUE");
    expect(commissionState({ status: "COMPLETED", due: n(0), paid: n(0), dueDate: "2026-12-21", today: "2027-01-22" })).toBe("NONE");
    expect(commissionState({ status: "COMPLETED", due: n(100), paid: n(100), dueDate: "2026-12-21", today: "2027-01-22" })).toBe("PAID");
  });
  it("2026-12-13 partial payments: 미납 / 일부 입금 / 완납; a partly paid final commission stays unpaid / overdue", () => {
    expect(commissionPayment(n(100), n(0))).toBe("UNPAID");
    expect(commissionPayment(n(100), n(40))).toBe("PARTIAL");
    expect(commissionPayment(n(100), n(100))).toBe("PAID");
    expect(commissionPayment(n(0), n(0))).toBe("NONE");
    expect(commissionState({ status: "COMPLETED", due: n(100), paid: n(40), dueDate: "2026-12-21", today: "2026-12-21" })).toBe("UNPAID");
    expect(commissionState({ status: "COMPLETED", due: n(100), paid: n(99), dueDate: "2026-12-21", today: "2026-12-22" })).toBe("OVERDUE");
    expect(commissionState({ status: "CONFIRMED", due: n(100), paid: n(40), dueDate: "2026-12-21", today: "2027-03-01" })).toBe("PROVISIONAL");
  });
  it("a CONFIRMED booking's commission is provisional — never overdue (2026-12-10); 결과 입력 필요 from service date + 1", () => {
    expect(commissionState({ status: "CONFIRMED", due: n(100), paid: n(0), dueDate: "2026-12-21", today: "2026-12-20" })).toBe("PROVISIONAL");
    expect(commissionState({ status: "CONFIRMED", due: n(100), paid: n(0), dueDate: "2026-12-21", today: "2027-03-01" })).toBe("PROVISIONAL");
    expect(commissionState({ status: "CONFIRMED", due: n(0), paid: n(0), dueDate: "2026-12-21", today: "2027-03-01" })).toBe("NONE");
    expect(resultNeeded({ status: "CONFIRMED", serviceDate: "2026-12-20", today: "2026-12-20" })).toBe(false);
    expect(resultNeeded({ status: "CONFIRMED", serviceDate: "2026-12-20", today: "2026-12-21" })).toBe(true);
    for (const status of ["COMPLETED", "NO_SHOW", "CANCELLED"] as const) expect(resultNeeded({ status, serviceDate: "2026-12-20", today: "2027-01-01" })).toBe(false);
  });
});

describe("policy text and setting", () => {
  it("customer text (zh-CN / ko) is generated from the tiers", () => {
    expect(policyLines(POLICY, "zh-CN")).toEqual(["出行日3天前（含）取消: 全额退款", "出行前1–2天取消: 退还50%", "出行当天取消: 不退款", "未到场（未取消且未出行）：不退款"]);
    expect(policyLines(POLICY, "ko")).toEqual(["이용일 3일 전까지 취소: 전액 환불", "이용일 1~2일 전 취소: 50% 환불", "이용 당일 취소: 환불 없음", "노쇼(연락 없이 불참): 환불 없음"]);
  });
  it("setting travel.booking.policy needs a same-day tier, unique thresholds, bp ≤ 10000", () => {
    expect(parseSettingValue("travel.booking.policy", POLICY)).toEqual(POLICY);
    const bad = (v: unknown) => () => parseSettingValue("travel.booking.policy", v);
    expect(bad({ ...POLICY, tiers: [{ minDaysBefore: 3, refundBp: 10000 }] })).toThrow();
    expect(bad({ ...POLICY, tiers: [{ minDaysBefore: 0, refundBp: 0 }, { minDaysBefore: 0, refundBp: 5000 }] })).toThrow();
    expect(bad({ ...POLICY, forfeitPlatformBp: 10001 })).toThrow();
    expect(parseSettingValue("travel.resultMissingDays", 3)).toBe(3);
  });
});

describe("RBAC — agency travel inquiries and bookings", () => {
  const ROLES: Role[] = ["ADMIN", "BROKER", "INTERPRETER", "STORE", "AGENCY", "ADVERTISER", "SELLER", "CUSTOMER"];
  it("actions: AGENCY reads / records, only ADMIN supervises; nobody else gets anything new", () => {
    expect(ACTIONS).toEqual(expect.arrayContaining(["travel_booking:read", "travel_booking:record", "travel_booking:supervise"]));
    for (const r of ROLES) {
      expect(can(r, "travel_booking:read")).toBe(r === "ADMIN" || r === "AGENCY");
      expect(can(r, "travel_booking:record")).toBe(r === "ADMIN" || r === "AGENCY");
      expect(can(r, "travel_booking:supervise")).toBe(r === "ADMIN");
    }
    expect(can("AGENCY", "inquiry:read") && can("AGENCY", "inquiry:update")).toBe(true);
    for (const a of ["inquiry:assign", "inquiry:attribution_override", "inquiry:sell_photos", "orders:manage", "contract:read"] as const) expect(can("AGENCY", a)).toBe(false);
    for (const r of ["SELLER", "ADVERTISER", "STORE"] as const) expect(can(r, "inquiry:read")).toBe(false);
  });
  it("agency A sees its own TOUR inquiries only — never agency B's, never shop / real estate", () => {
    const a: Actor = { id: "ua", role: "AGENCY", agencyId: "agA" };
    const inq = (x: { agencyId: string | null; kind: string }) => ({ officeId: null, interpreterId: null, storeId: null, userId: null, ...x });
    expect(canAccessInquiry(a, inq({ agencyId: "agA", kind: "TOUR" }))).toBe(true);
    expect(canAccessInquiry(a, inq({ agencyId: "agB", kind: "TOUR" }))).toBe(false);
    expect(canAccessInquiry(a, inq({ agencyId: "agA", kind: "SHOP" }))).toBe(false);
    expect(canAccessInquiry(a, inq({ agencyId: null, kind: "TOUR" }))).toBe(false);
    expect(canAccessInquiry({ id: "x", role: "AGENCY", agencyId: null }, inq({ agencyId: null, kind: "TOUR" }))).toBe(false);
    expect(inquiryScope(a)).toEqual({ agencyId: "agA", kind: "TOUR", targetType: "travel_product" });
    expect(inquiryScope({ id: "x", role: "AGENCY", agencyId: null })).toMatchObject({ agencyId: "__none__" });
    expect(bookingScope(a)).toEqual({ agencyId: "agA" });
    expect(bookingScope({ id: "x", role: "SELLER" })).toEqual({ id: "__none__" });
    expect(bookingScope({ id: "x", role: "ADMIN" })).toEqual({});
  });
  it("agency status changes: 상담 중 / 성사 안 됨 / reopen; 예약 확정 only by recording the booking", () => {
    expect(checkTransition("AGENCY", "NEW", "CONTACTED").ok).toBe(true);
    expect(checkTransition("AGENCY", "CONTACTED", "CLOSED").ok).toBe(true);
    expect(checkTransition("AGENCY", "CLOSED", "CONTACTED").ok).toBe(true);
    expect(checkTransition("AGENCY", "CONTACTED", "CONTRACTED")).toEqual({ ok: false, code: "TRANSITION_FORBIDDEN" });
    expect(checkTransition("BROKER", "CLOSED", "CONTACTED")).toEqual({ ok: false, code: "TRANSITION_FORBIDDEN" });
  });
});

describe("결과 미입력 flag", () => {
  const base = { kind: "TOUR" as const, agencyId: "agA", status: "CONTACTED" as const };
  it("later of creation date / travel date + N days must be before today (KST)", () => {
    const created = new Date("2026-12-01T15:30:00Z"); // 2026-12-02 KST
    expect(resultMissingOf({ ...base, createdAt: created, checkIn: null }, false, 3, "2026-12-05")).toBe(false);
    expect(resultMissingOf({ ...base, createdAt: created, checkIn: null }, false, 3, "2026-12-06")).toBe(true);
    expect(resultMissingOf({ ...base, createdAt: created, checkIn: new Date("2026-12-10T00:00:00Z") }, false, 3, "2026-12-13")).toBe(false);
    expect(resultMissingOf({ ...base, createdAt: created, checkIn: new Date("2026-12-10T00:00:00Z") }, false, 3, "2026-12-14")).toBe(true);
    expect(resultMissingOf({ ...base, createdAt: created, checkIn: null }, true, 3, "2027-01-01")).toBe(false);
    expect(resultMissingOf({ ...base, status: "CLOSED", createdAt: created, checkIn: null }, false, 3, "2027-01-01")).toBe(false);
    expect(resultMissingOf({ ...base, agencyId: null, createdAt: created, checkIn: null }, false, 3, "2027-01-01")).toBe(false);
  });
});
