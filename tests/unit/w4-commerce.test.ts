/**
 * W4 commerce — pure parts: order split (PCT / FIXED / VAT / cap / remainder), refund deltas, refund rules at KST day
 * boundaries, refund settings validation. No database.
 */
import { describe, expect, it } from "vitest";
import { computeCommerceSplit, refundOf, splitDeltas, sumLines, UNRESOLVED_TO_PLATFORM, type CommerceSnapshot } from "@/server/commerce/split";
import { evaluateShop, evaluateTravel, kstDay, serviceDatePassed, serviceMonth } from "@/server/commerce/refund-rules";
import { parseSettingValue } from "@/server/settings";

const n = (x: number) => BigInt(x);
function snap(rows: CommerceSnapshot["rows"], vatBp = 1000, vatParties = ["pt_platform"]): CommerceSnapshot {
  const parties: CommerceSnapshot["partyTypes"] = {
    pt_platform: { code: "PLATFORM", nameKo: "플랫폼", resolver: "PLATFORM", vatOnFee: vatParties.includes("pt_platform") },
    pt_store: { code: "STORE", nameKo: "QR매장", resolver: "ATTRIBUTED_STORE", vatOnFee: vatParties.includes("pt_store") },
    pt_x: { code: "X", nameKo: "기타", resolver: "MANUAL", vatOnFee: vatParties.includes("pt_x") },
  };
  return {
    snapshotAt: "", versionId: "v", ownerType: "SHOP_ITEM", ownerId: "i", version: 1, effectiveFrom: "", vatBp, rows, partyTypes: parties,
    rounding: { mode: "FLOOR", unit: 1 }, supplierPartyTypeId: "pt_supplier", supplier: { accountKind: "USER", accountId: "seller" },
    payees: rows.map((r) => (r.partyTypeId === "pt_store" ? { accountKind: "STORE", accountId: "store1" } : { accountKind: null, accountId: null })),
  };
}
const TEMPLATE = snap([
  { partyTypeId: "pt_platform", accountKind: null, accountId: null, mode: "PCT", valueBp: 1000, amountWon: null },
  { partyTypeId: "pt_store", accountKind: null, accountId: null, mode: "PCT", valueBp: 0, amountWon: null },
]);
const amounts = (l: ReturnType<typeof computeCommerceSplit>["lines"]) => l.map((x) => [x.partyTypeId, Number(x.amount), Number(x.vatAmount)]);

describe("commerce split", () => {
  it("row without payee: REMAINDER_PARTY snapshot flags UNRESOLVED_TO_PLATFORM (amounts unchanged); HOLD / legacy: no flag", () => {
    const rows: CommerceSnapshot["rows"] = [
      { partyTypeId: "pt_platform", accountKind: null, accountId: null, mode: "PCT", valueBp: 1000, amountWon: null },
      { partyTypeId: "pt_store", accountKind: null, accountId: null, mode: "PCT", valueBp: 500, amountWon: null },
    ];
    const noStore = { ...snap(rows), payees: [{ accountKind: null, accountId: null }, { accountKind: null, accountId: null }] } as CommerceSnapshot;
    const rp = computeCommerceSplit({ ...noStore, unresolvedShareTo: "REMAINDER_PARTY" }, n(100_000), 1).lines;
    expect(rp.map((l) => [l.partyTypeId, Number(l.amount), l.note])).toEqual([["pt_platform", 10_000, null], ["pt_store", 5_000, UNRESOLVED_TO_PLATFORM], ["pt_supplier", 84_000, null]]);
    const hold = computeCommerceSplit({ ...noStore, unresolvedShareTo: "HOLD" }, n(100_000), 1).lines;
    expect(hold.map((l) => [Number(l.amount), l.note])).toEqual([[10_000, null], [5_000, null], [84_000, null]]);
    expect(computeCommerceSplit(noStore, n(100_000), 1).lines.every((l) => l.note === null)).toBe(true);
    // with a payee: never flagged
    expect(computeCommerceSplit({ ...snap(rows), unresolvedShareTo: "REMAINDER_PARTY" }, n(100_000), 1).lines.every((l) => l.note === null)).toBe(true);
  });

  it("template 10% (VAT on top) + store 0% + supplier remainder; sums to the base", () => {
    const { lines, capped } = computeCommerceSplit(TEMPLATE, n(120_000), 1);
    expect(amounts(lines)).toEqual([["pt_platform", 12_000, 1_200], ["pt_store", 0, 0], ["pt_supplier", 106_800, 0]]);
    expect(lines[1]).toMatchObject({ accountKind: "STORE", accountId: "store1" });
    expect(lines[2]).toMatchObject({ isSupplierRemainder: true, accountKind: "USER", accountId: "seller", sort: 2 });
    expect(sumLines(lines)).toBe(n(120_000));
    expect(capped).toBe(false);
  });

  it("rates come from the snapshot (no hardcoded rate): 7.5% / VAT 0 / odd amounts floor", () => {
    const s = snap([{ partyTypeId: "pt_platform", accountKind: null, accountId: null, mode: "PCT", valueBp: 750, amountWon: null }], 0);
    const { lines } = computeCommerceSplit(s, n(99_999), 1);
    expect(amounts(lines)).toEqual([["pt_platform", 7_499, 0], ["pt_supplier", 92_500, 0]]);
  });

  it("FIXED × qty; capped (with its VAT) when it does not fit; remainder never negative", () => {
    const s = snap([{ partyTypeId: "pt_platform", accountKind: null, accountId: null, mode: "FIXED", valueBp: null, amountWon: 50_000 }]);
    expect(amounts(computeCommerceSplit(s, n(120_000), 2).lines)).toEqual([["pt_platform", 100_000, 10_000], ["pt_supplier", 10_000, 0]]);
    const c = computeCommerceSplit(s, n(30_000), 1);
    expect(c.capped).toBe(true);
    expect(amounts(c.lines)).toEqual([["pt_platform", 27_273, 2_727], ["pt_supplier", 0, 0]]);
    expect(sumLines(c.lines)).toBe(n(30_000));
    // PCT 100% + VAT cannot exceed the base either
    const p = computeCommerceSplit(snap([{ partyTypeId: "pt_platform", accountKind: null, accountId: null, mode: "PCT", valueBp: 10_000, amountWon: null }]), n(11_000), 1);
    expect(sumLines(p.lines)).toBe(n(11_000));
    expect(p.lines.every((l) => l.amount >= n(0))).toBe(true);
  });

  it("partial refund re-split: deltas sum to −refund exactly, per line target − so far", () => {
    const orig = computeCommerceSplit(TEMPLATE, n(178_000), 2).lines;
    const target = computeCommerceSplit(TEMPLATE, n(89_000), 2).lines;
    const d = splitDeltas(orig, target);
    expect(amounts(d)).toEqual([["pt_platform", -8_900, -890], ["pt_supplier", -79_210, 0]]);
    expect(sumLines(d)).toBe(n(-89_000));
    // second refund on top of the first adjustment
    const t2 = computeCommerceSplit(TEMPLATE, n(10_001), 2).lines;
    const d2 = splitDeltas([...orig, ...d], t2);
    expect(sumLines(d2)).toBe(n(10_001 - 89_000));
    expect(sumLines([...orig, ...d, ...d2])).toBe(n(10_001));
  });

  it("refund of a percentage is rounded up for the customer", () => {
    expect(refundOf(n(178_000), 5000)).toBe(n(89_000));
    expect(refundOf(n(89_001), 5000)).toBe(n(44_501));
    expect(refundOf(n(89_001), 0)).toBe(n(0));
    expect(refundOf(n(89_001), 10_000)).toBe(n(89_001));
  });
});

const TIERS = [
  { minDaysBefore: 2, refundBp: 10000 },
  { minDaysBefore: 1, refundBp: 5000 },
  { minDaysBefore: 0, refundBp: 0 },
];
const svc = new Date("2026-12-20T00:00:00.000Z"); // @db.Date value

describe("refund rules (KST calendar days)", () => {
  it("travel tiers at the day boundaries", () => {
    const at = (s: string) => evaluateTravel(TIERS, svc, new Date(s));
    expect(at("2026-12-19T23:59:59+09:00")).toMatchObject({ daysBefore: 1, refundBp: 5000, cancellable: true, ruleCode: "TRAVEL_TIER" });
    expect(at("2026-12-20T00:00:00+09:00")).toMatchObject({ daysBefore: 0, refundBp: 0, cancellable: true });
    expect(at("2026-12-19T15:00:00Z")).toMatchObject({ daysBefore: 0, refundBp: 0 }); // = 00:00 KST on the 20th
    expect(at("2026-12-19T14:59:59Z")).toMatchObject({ daysBefore: 1, refundBp: 5000 });
    expect(at("2026-12-18T23:59:59+09:00")).toMatchObject({ daysBefore: 2, refundBp: 10000 });
    expect(at("2026-12-01T09:00:00+09:00")).toMatchObject({ daysBefore: 19, refundBp: 10000 });
    expect(at("2026-12-21T00:00:00+09:00")).toMatchObject({ ruleCode: "TRAVEL_AFTER_SERVICE", cancellable: false, refundBp: 0 });
  });

  it("travel tiers are data: another tier table changes the result", () => {
    const t = [{ minDaysBefore: 3, refundBp: 9000 }, { minDaysBefore: 0, refundBp: 2000 }];
    expect(evaluateTravel(t, svc, new Date("2026-12-18T12:00:00+09:00"))).toMatchObject({ daysBefore: 2, refundBp: 2000 });
    expect(evaluateTravel(t, svc, new Date("2026-12-17T12:00:00+09:00"))).toMatchObject({ daysBefore: 3, refundBp: 9000 });
  });

  it("shop: same KST day + unopened only; opened / next day not cancellable; before receipt per setting", () => {
    const rule = { fullRefundSameDayUnopened: true, otherwise: "none" as const, beforeReceipt: "full" as const };
    const recv = new Date("2026-12-10T10:00:00+09:00");
    expect(evaluateShop(rule, recv, new Date("2026-12-10T23:59:59+09:00"), true)).toMatchObject({ ruleCode: "SHOP_SAME_DAY_UNOPENED", refundBp: 10000, cancellable: true });
    expect(evaluateShop(rule, recv, new Date("2026-12-10T23:59:59+09:00"), false)).toMatchObject({ ruleCode: "SHOP_NOT_REFUNDABLE", cancellable: false, sameDay: true });
    expect(evaluateShop(rule, recv, new Date("2026-12-11T00:00:00+09:00"), true)).toMatchObject({ ruleCode: "SHOP_NOT_REFUNDABLE", cancellable: false, sameDay: false });
    expect(evaluateShop(rule, null, new Date("2026-12-11T00:00:00+09:00"), undefined)).toMatchObject({ ruleCode: "SHOP_BEFORE_RECEIPT", refundBp: 10000 });
    expect(evaluateShop({ ...rule, beforeReceipt: "none" }, null, new Date(), undefined)).toMatchObject({ cancellable: false });
    expect(evaluateShop({ ...rule, fullRefundSameDayUnopened: false }, recv, new Date("2026-12-10T12:00:00+09:00"), true)).toMatchObject({ cancellable: false });
    expect(kstDay(new Date("2026-12-10T14:59:59Z"))).toBe(kstDay(recv));
    expect(kstDay(new Date("2026-12-10T15:00:00Z"))).toBe(kstDay(recv) + 1);
  });

  it("refund settings are validated", () => {
    expect(parseSettingValue("refund.travel.tiers", TIERS)).toEqual(TIERS);
    expect(() => parseSettingValue("refund.travel.tiers", [{ minDaysBefore: 1, refundBp: 5000 }])).toThrow();
    expect(() => parseSettingValue("refund.travel.tiers", [{ minDaysBefore: 0, refundBp: 0 }, { minDaysBefore: 0, refundBp: 10 }])).toThrow();
    expect(() => parseSettingValue("refund.travel.tiers", [{ minDaysBefore: 0, refundBp: 10001 }])).toThrow();
    expect(parseSettingValue("refund.shop", { fullRefundSameDayUnopened: true, otherwise: "none", beforeReceipt: "full" })).toBeTruthy();
    expect(() => parseSettingValue("refund.shop", { fullRefundSameDayUnopened: true, otherwise: "partial", beforeReceipt: "full" })).toThrow();
    expect(() => parseSettingValue("commerce.rounding", { mode: "FLOOR", unit: 0 })).toThrow();
  });
});

describe("travel no-show: service date passed (KST) + settlement base month", () => {
  const sd = new Date("2026-12-31T00:00:00.000Z"); // @db.Date 2026-12-31
  it("passed only from the KST day after the service date", () => {
    expect(serviceDatePassed(sd, new Date("2026-12-31T23:59:59+09:00"))).toBe(false); // service day itself
    expect(serviceDatePassed(sd, new Date("2027-01-01T00:00:00+09:00"))).toBe(true);
    expect(serviceDatePassed(sd, new Date("2026-12-31T15:00:00Z"))).toBe(true); // = 2027-01-01 00:00 KST
    expect(serviceDatePassed(sd, new Date("2026-12-31T14:59:59Z"))).toBe(false);
  });
  it("base month = month of the service date (not of processing)", () => {
    expect(serviceMonth(sd)).toBe("2026-12");
    expect(serviceMonth(new Date("2027-01-01T00:00:00.000Z"))).toBe("2027-01");
  });
});
