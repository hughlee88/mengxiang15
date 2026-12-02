/**
 * W4 settlement audit — PURE engine checks (independent of the implementer's tests).
 * The snapshot is written from the owner's rate sheet 2026-12-05 (spec), NOT copied from the migration; the DB audit
 * test (w4-settlement-audit-db.test.ts) asserts the migrated version equals SPEC_BRACKETS below.
 * Every expected amount is hand-computed (FLOOR to 1원, remainder → platform).
 */
import { describe, expect, it } from "vitest";
import { ApiError } from "@/server/errors";
import { computeBrokerageFee, resolvePropertyClass, splitFee, type FeeInput, type FeeSnapshot } from "@/server/settlement/engine";
import { kstMonthOf, kstMonthRange, payoutDueDate } from "@/server/settlement/months";

const B = (x: number) => BigInt(x);
type Row = [cls: "HOUSING" | "OFFICETEL" | "OTHER", deal: "SALE" | "LEASE", min: number, max: number | null, bp: number, cap: number | null, neg: boolean];
export const SPEC_BRACKETS: Row[] = [
  ["HOUSING", "SALE", 0, 50_000_000, 60, 250_000, false],
  ["HOUSING", "SALE", 50_000_000, 200_000_000, 50, 800_000, false],
  ["HOUSING", "SALE", 200_000_000, 600_000_000, 40, null, false],
  ["HOUSING", "SALE", 600_000_000, 900_000_000, 50, null, false],
  ["HOUSING", "SALE", 900_000_000, null, 90, null, true],
  ["HOUSING", "LEASE", 0, 50_000_000, 50, 200_000, false],
  ["HOUSING", "LEASE", 50_000_000, 100_000_000, 40, 300_000, false],
  ["HOUSING", "LEASE", 100_000_000, 300_000_000, 30, null, false],
  ["HOUSING", "LEASE", 300_000_000, 600_000_000, 40, null, false],
  ["HOUSING", "LEASE", 600_000_000, null, 80, null, true],
  ["OFFICETEL", "SALE", 0, null, 50, null, false],
  ["OFFICETEL", "LEASE", 0, null, 40, null, false],
  ["OTHER", "SALE", 0, null, 90, null, true],
  ["OTHER", "LEASE", 0, null, 90, null, true],
];

const SNAP: FeeSnapshot = {
  version: 2,
  brackets: SPEC_BRACKETS.map(([propertyClass, dealKind, minAmount, maxAmount, rateBp, capAmount, negotiable]) => ({ propertyClass, dealKind, minAmount, maxAmount, rateBp, capAmount, negotiable })),
  rentFormula: { monthlyMultiplier: 100, fallbackMultiplier: 70, fallbackThreshold: 50_000_000, annualRentDivisor: 12 },
  splits: [
    { dealKind: "LEASE", payerSide: "TENANT", partyTypeId: "b", ratioBp: 4000 },
    { dealKind: "LEASE", payerSide: "TENANT", partyTypeId: "p", ratioBp: 4000 },
    { dealKind: "LEASE", payerSide: "TENANT", partyTypeId: "s", ratioBp: 600 },
    { dealKind: "LEASE", payerSide: "TENANT", partyTypeId: "i", ratioBp: 1400 },
    { dealKind: "LEASE", payerSide: "LANDLORD", partyTypeId: "b", ratioBp: 6000 },
    { dealKind: "LEASE", payerSide: "LANDLORD", partyTypeId: "p", ratioBp: 4000 },
  ],
  rounding: { mode: "FLOOR", unit: 1 },
  remainderPartyTypeId: "p",
  partyTypes: { b: { code: "B", resolver: "OFFICE" }, p: { code: "P", resolver: "PLATFORM" }, s: { code: "S", resolver: "ATTRIBUTED_STORE" }, i: { code: "I", resolver: "ASSIGNED_INTERPRETER" } },
};

const lease = (deposit: number, monthly: number | null, x: Partial<FeeInput> = {}): FeeInput => ({
  dealKind: "LEASE", deposit: B(deposit), monthlyRent: monthly === null ? null : B(monthly), annualRent: null, salePrice: null, propertyClass: "HOUSING",
  paySides: ["TENANT"], agreedRateBp: {}, brokerVatBp: null, ...x,
});
const sale = (price: number, x: Partial<FeeInput> = {}): FeeInput => ({
  dealKind: "SALE", deposit: null, monthlyRent: null, annualRent: null, salePrice: B(price), propertyClass: "HOUSING", paySides: ["BUYER"], agreedRateBp: {}, brokerVatBp: null, ...x,
});
const fee = (s: FeeSnapshot, i: FeeInput) => {
  const r = computeBrokerageFee(s, i);
  return { tx: Number(r.transaction.amount), fee: Number(r.sides[0]!.fee), cap: r.sides[0]!.capApplied, rate: r.sides[0]!.rateAppliedBp, status: r.sides[0]!.status };
};
const err = (f: () => unknown) => {
  try { f(); return null; } catch (e) { return e instanceof ApiError ? e.code : String(e); }
};

describe("audit: brokerage fee at every bracket edge (hand-computed)", () => {
  // [label, input, transaction amount, fee]
  const cases: [string, FeeInput, number, number][] = [
    ["L1 30M+250k → ×100=55M → 0.4%", lease(30_000_000, 250_000), 55_000_000, 220_000],
    ["L2 5M+500k → ×100=55M", lease(5_000_000, 500_000), 55_000_000, 220_000],
    ["L3 3M+400k → 43M<50M → ×70=31M → 0.5%", lease(3_000_000, 400_000), 31_000_000, 155_000],
    ["L4 연세 6M, 보증금 0 → 월 500k → 50M (경계, ×100 유지) → 0.4%", lease(0, null, { annualRent: B(6_000_000) }), 50_000_000, 200_000],
    ["L5 0+499,999 → 49,999,900 <50M → ×70=34,999,930 → 174,999.65 → FLOOR", lease(0, 499_999), 34_999_930, 174_999],
    ["L6 연세 5,999,999 → 월 499,999 (절사) → 같은 결과", lease(0, null, { annualRent: B(5_999_999) }), 34_999_930, 174_999],
    ["L7 연세 6,000,011 → 월 500,000 (절사)", lease(0, null, { annualRent: B(6_000_011) }), 50_000_000, 200_000],
    ["L8 전세 49,999,999 → 249,999 → 한도 200,000", lease(49_999_999, 0), 49_999_999, 200_000],
    ["L9 전세 50,000,000 → 0.4% 200,000 (한도 300k 미적용)", lease(50_000_000, null), 50_000_000, 200_000],
    ["L10 전세 99,999,999 → 399,999 → 한도 300,000", lease(99_999_999, 0), 99_999_999, 300_000],
    ["L11 전세 100,000,000 → 0.3% 300,000", lease(100_000_000, 0), 100_000_000, 300_000],
    ["L12 전세 299,999,999 → 899,999", lease(299_999_999, 0), 299_999_999, 899_999],
    ["L13 전세 300,000,000 → 0.4% 1,200,000", lease(300_000_000, 0), 300_000_000, 1_200_000],
    ["L14 전세 599,999,999 → 2,399,999", lease(599_999_999, 0), 599_999_999, 2_399_999],
    ["L15 전세 600M 합의 0.8% → 4,800,000", lease(600_000_000, 0, { agreedRateBp: { TENANT: 80 } }), 600_000_000, 4_800_000],
    ["L16 전세 600M 합의 0.55% → 3,300,000", lease(600_000_000, 0, { agreedRateBp: { TENANT: 55 } }), 600_000_000, 3_300_000],
    ["L17 49,300,000+10,000 → 50,300,000 ≥50M → ×100 → 0.4% 201,200", lease(49_300_000, 10_000), 50_300_000, 201_200],
    ["L18 1+1 → 101 <50M → ×70 = 71 → 0.355 → 0", lease(1, 1), 71, 0],
    ["S1 49,999,999 → 299,999.994 → 299,999 → 한도 250,000", sale(49_999_999), 49_999_999, 250_000],
    ["S2 41,666,666 → 249,999.996 → 249,999 (한도 미만)", sale(41_666_666), 41_666_666, 249_999],
    ["S3 50,000,000 → 0.5% 250,000", sale(50_000_000), 50_000_000, 250_000],
    ["S4 160,000,000 → 800,000 (=한도)", sale(160_000_000), 160_000_000, 800_000],
    ["S5 199,999,999 → 999,999 → 한도 800,000", sale(199_999_999), 199_999_999, 800_000],
    ["S6 200,000,000 → 0.4% 800,000", sale(200_000_000), 200_000_000, 800_000],
    ["S7 599,999,999 → 2,399,999", sale(599_999_999), 599_999_999, 2_399_999],
    ["S8 600,000,000 → 0.5% 3,000,000", sale(600_000_000), 600_000_000, 3_000_000],
    ["S9 899,999,999 → 4,499,999", sale(899_999_999), 899_999_999, 4_499_999],
    ["S10 1,000,000,000 합의 0.9% → 9,000,000", sale(1_000_000_000, { agreedRateBp: { BUYER: 90 } }), 1_000_000_000, 9_000_000],
    ["S11 900,000,000 합의 0.45% → 4,050,000", sale(900_000_000, { agreedRateBp: { BUYER: 45 } }), 900_000_000, 4_050_000],
    ["S12 600M 합의 0.3% (비협의 구간, 상한 이내) → 1,800,000", sale(600_000_000, { agreedRateBp: { BUYER: 30 } }), 600_000_000, 1_800_000],
    ["O1 오피스텔(요건 충족) 매매 300M → 0.5% 1,500,000", sale(300_000_000, { propertyClass: "OFFICETEL" }), 300_000_000, 1_500_000],
    ["O2 오피스텔(요건 충족) 임대 100M → 0.4% 400,000", lease(100_000_000, 0, { propertyClass: "OFFICETEL" }), 100_000_000, 400_000],
    ["O3 오피스텔 임대 3M+400k → ×70 31M → 0.4% 124,000", lease(3_000_000, 400_000, { propertyClass: "OFFICETEL" }), 31_000_000, 124_000],
    ["X1 그 외 임대 100M 합의 0.9% → 900,000", lease(100_000_000, 0, { propertyClass: "OTHER", agreedRateBp: { TENANT: 90 } }), 100_000_000, 900_000],
    ["X2 그 외 매매 333,333,333 합의 0.9% → 2,999,999.997 → 2,999,999", sale(333_333_333, { propertyClass: "OTHER", agreedRateBp: { BUYER: 90 } }), 333_333_333, 2_999_999],
  ];
  it.each(cases)("%s", (_l, input, tx, expected) => {
    const r = fee(SNAP, input);
    expect(r.tx).toBe(tx);
    expect(r.fee).toBe(expected);
    expect(r.status).toBe("OK");
  });

  it("negotiable brackets without agreed rate → 422 AGREED_RATE_REQUIRED; above max → AGREED_RATE_EXCEEDS_MAX", () => {
    expect(err(() => computeBrokerageFee(SNAP, sale(1_000_000_000)))).toBe("AGREED_RATE_REQUIRED");
    expect(err(() => computeBrokerageFee(SNAP, sale(900_000_000)))).toBe("AGREED_RATE_REQUIRED");
    expect(err(() => computeBrokerageFee(SNAP, lease(600_000_000, 0)))).toBe("AGREED_RATE_REQUIRED");
    expect(err(() => computeBrokerageFee(SNAP, sale(1_000_000_000, { agreedRateBp: { BUYER: 91 } })))).toBe("AGREED_RATE_EXCEEDS_MAX");
    expect(err(() => computeBrokerageFee(SNAP, lease(600_000_000, 0, { agreedRateBp: { TENANT: 81 } })))).toBe("AGREED_RATE_EXCEEDS_MAX");
    expect(err(() => computeBrokerageFee(SNAP, sale(100_000_000, { agreedRateBp: { BUYER: 51 } })))).toBe("AGREED_RATE_EXCEEDS_MAX");
    expect(err(() => computeBrokerageFee(SNAP, lease(10_000_000, 0, { propertyClass: "OTHER" })))).toBe("AGREED_RATE_REQUIRED");
    // agreed rate 0 is a real value (free brokerage), not "missing"
    expect(fee(SNAP, sale(1_000_000_000, { agreedRateBp: { BUYER: 0 } })).fee).toBe(0);
  });

  it("officetel: qualified → OFFICETEL, not qualified / unknown → OTHER (negotiable)", () => {
    expect(resolvePropertyClass({ objType: "OFFICETEL", ptype: null }, true)).toBe("OFFICETEL");
    expect(resolvePropertyClass({ objType: "OFFICETEL", ptype: null }, false)).toBe("OTHER");
    expect(resolvePropertyClass({ objType: "OFFICETEL", ptype: null }, null)).toBe("OTHER");
    expect(resolvePropertyClass({ objType: null, ptype: "officetel" }, true)).toBe("OFFICETEL");
    expect(resolvePropertyClass({ objType: "APT", ptype: null }, null)).toBe("HOUSING");
    expect(resolvePropertyClass({ objType: "SHOP", ptype: null }, null)).toBe("OTHER");
  });

  it("broker VAT (10%) is display-only: split total = fee excl. VAT", () => {
    const r = computeBrokerageFee(SNAP, lease(30_000_000, 250_000, { brokerVatBp: 1000 }));
    expect(Number(r.sides[0]!.fee)).toBe(220_000);
    expect(Number(r.sides[0]!.vatAmount)).toBe(22_000);
    const parts = splitFee(r.sides[0]!.fee, SNAP.splits.filter((s) => s.payerSide === "TENANT"), SNAP.rounding, "p", () => ({ accountKind: null, accountId: null }));
    expect(parts.reduce((a, x) => a + x.amount, B(0))).toBe(B(220_000));
  });
});

describe("audit: splits 40/40/6/14 and 60/40, FLOOR + remainder → platform", () => {
  const split = (total: number, side: "TENANT" | "LANDLORD") =>
    splitFee(B(total), SNAP.splits.filter((s) => s.payerSide === side), SNAP.rounding, "p", () => ({ accountKind: null, accountId: null }))
      .map((x) => [x.partyTypeId, Number(x.amount), x.isRemainder] as const);
  it("tenant 220,000 → 88,000 / 88,000 / 13,200 / 30,800 (no remainder)", () => {
    expect(split(220_000, "TENANT")).toEqual([["b", 88_000, false], ["p", 88_000, false], ["s", 13_200, false], ["i", 30_800, false]]);
  });
  it("tenant 155,000 → 62,000 / 62,000 / 9,300 / 21,700", () => {
    expect(split(155_000, "TENANT")).toEqual([["b", 62_000, false], ["p", 62_000, false], ["s", 9_300, false], ["i", 21_700, false]]);
  });
  it("tenant 174,999 → 69,999 / 69,999 / 10,499 / 24,499 + remainder 3 → platform", () => {
    expect(split(174_999, "TENANT")).toEqual([["b", 69_999, false], ["p", 69_999, false], ["s", 10_499, false], ["i", 24_499, false], ["p", 3, true]]);
  });
  it("landlord 174,999 → 104,999 / 69,999 + remainder 1 → platform", () => {
    expect(split(174_999, "LANDLORD")).toEqual([["b", 104_999, false], ["p", 69_999, false], ["p", 1, true]]);
  });
  it("landlord 300,000 → 180,000 / 120,000", () => {
    expect(split(300_000, "LANDLORD")).toEqual([["b", 180_000, false], ["p", 120_000, false]]);
  });
  it("tiny fee 1원 → all to platform remainder; 0원 → nothing", () => {
    expect(split(1, "TENANT").filter((r) => r[1] > 0)).toEqual([["p", 1, true]]);
    expect(split(0, "TENANT").every((r) => r[1] === 0)).toBe(true);
  });
});

describe("audit: settings drive the result (no hardcoded values)", () => {
  it("changed ratios / new party type / rounding unit / multipliers / brackets change the output", () => {
    const s2: FeeSnapshot = structuredClone(SNAP);
    s2.splits = [
      { dealKind: "LEASE", payerSide: "TENANT", partyTypeId: "b", ratioBp: 3000 },
      { dealKind: "LEASE", payerSide: "TENANT", partyTypeId: "p", ratioBp: 3500 },
      { dealKind: "LEASE", payerSide: "TENANT", partyTypeId: "s", ratioBp: 1000 },
      { dealKind: "LEASE", payerSide: "TENANT", partyTypeId: "i", ratioBp: 1500 },
      { dealKind: "LEASE", payerSide: "TENANT", partyTypeId: "travel", ratioBp: 1000 },
    ];
    s2.partyTypes.travel = { code: "TRAVEL", resolver: "MANUAL" };
    const parts = splitFee(B(220_000), s2.splits, s2.rounding, "p", () => ({ accountKind: null, accountId: null })).map((x) => [x.partyTypeId, Number(x.amount)]);
    expect(parts).toEqual([["b", 66_000], ["p", 77_000], ["s", 22_000], ["i", 33_000], ["travel", 22_000]]);
    // rounding unit 100원 FLOOR: 174,999 × 6% = 10,499.94 → 10,400; remainder → platform
    const s3: FeeSnapshot = { ...structuredClone(SNAP), rounding: { mode: "FLOOR", unit: 100 } };
    const p3 = splitFee(B(174_999), s3.splits.filter((x) => x.payerSide === "TENANT"), s3.rounding, "p", () => ({ accountKind: null, accountId: null })).map((x) => Number(x.amount));
    expect(p3).toEqual([69_900, 69_900, 10_400, 24_400, 399]);
    // fee itself rounded to 100원: 174,999.65 → 174,900
    expect(fee(s3, lease(0, 499_999)).fee).toBe(174_900);
    // multipliers / threshold from snapshot
    const s4: FeeSnapshot = { ...structuredClone(SNAP), rentFormula: { monthlyMultiplier: 120, fallbackMultiplier: 80, fallbackThreshold: 60_000_000, annualRentDivisor: 10 } };
    expect(fee(s4, lease(3_000_000, 400_000)).tx).toBe(35_000_000); // 3M+400k×120=51M <60M → 3M+400k×80 = 35M
    expect(fee(s4, lease(0, null, { annualRent: B(6_000_000) })).tx).toBe(0 + 600_000 * 120); // 연세/10 = 600k ×120 = 72M ≥ 60M
  });
});

describe("audit: KST month boundary, payout due day 5 of next month", () => {
  it("23:59:59.999 KST stays in the month, 00:00 KST is the next month", () => {
    expect(kstMonthOf(new Date("2026-12-31T23:59:59.999+09:00"))).toBe("2026-12");
    expect(kstMonthOf(new Date("2027-01-01T00:00:00.000+09:00"))).toBe("2027-01");
    expect(kstMonthOf(new Date("2026-11-30T14:59:59.999Z"))).toBe("2026-11");
    expect(kstMonthOf(new Date("2026-11-30T15:00:00.000Z"))).toBe("2026-12");
    expect(kstMonthOf(new Date("2027-02-28T23:59:59.999+09:00"))).toBe("2027-02");
    const r = kstMonthRange("2026-12");
    expect([r.start.toISOString(), r.end.toISOString()]).toEqual(["2026-11-30T15:00:00.000Z", "2026-12-31T15:00:00.000Z"]);
    expect(payoutDueDate("2026-12", 5).date).toBe("2027-01-05");
    expect(payoutDueDate("2026-11", 5).date).toBe("2026-12-05");
  });
});
