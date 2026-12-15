/**
 * W4 settlement engine — pure tests (no DB). The snapshot below mirrors the owner's rate sheet (2026-12-05) that the
 * migration 20261206090000_w4_settlement_engine inserts; tests hold data, the engine does not.
 */
import { describe, expect, it } from "vitest";
import { ApiError } from "@/server/errors";
import {
  computeBrokerageFee, computeTransactionAmount, findBracket, paySidesOf, pct, resolvePayee, resolvePropertyClass, shareStatus, splitFee,
  statutoryMaxFee, suggestOfficetelQualified, unresolvedShareRule, UNRESOLVED_TO_PLATFORM, type FeeInput, type FeeSnapshot, type SnapshotBracket,
} from "@/server/settlement/engine";
import { kstDateOf, kstMonthOf, kstMonthRange, nextMonth, payoutDueDate } from "@/server/settlement/months";

const B = (x: number) => BigInt(x);
const br = (propertyClass: SnapshotBracket["propertyClass"], dealKind: SnapshotBracket["dealKind"], minAmount: number, maxAmount: number | null, rateBp: number, capAmount: number | null, negotiable = false): SnapshotBracket =>
  ({ id: `${propertyClass}_${dealKind}_${minAmount}`, propertyClass, dealKind, minAmount, maxAmount, rateBp, capAmount, negotiable, note: null });

const OWNER: FeeSnapshot = {
  version: 2,
  brackets: [
    br("HOUSING", "SALE", 0, 50_000_000, 60, 250_000),
    br("HOUSING", "SALE", 50_000_000, 200_000_000, 50, 800_000),
    br("HOUSING", "SALE", 200_000_000, 600_000_000, 40, null),
    br("HOUSING", "SALE", 600_000_000, 900_000_000, 50, null),
    br("HOUSING", "SALE", 900_000_000, null, 90, null, true),
    br("HOUSING", "LEASE", 0, 50_000_000, 50, 200_000),
    br("HOUSING", "LEASE", 50_000_000, 100_000_000, 40, 300_000),
    br("HOUSING", "LEASE", 100_000_000, 300_000_000, 30, null),
    br("HOUSING", "LEASE", 300_000_000, 600_000_000, 40, null),
    br("HOUSING", "LEASE", 600_000_000, null, 80, null, true),
    br("OFFICETEL", "SALE", 0, null, 50, null),
    br("OFFICETEL", "LEASE", 0, null, 40, null),
    br("OTHER", "SALE", 0, null, 90, null, true),
    br("OTHER", "LEASE", 0, null, 90, null, true),
  ],
  rentFormula: { monthlyMultiplier: 100, fallbackMultiplier: 70, fallbackThreshold: 50_000_000, annualRentDivisor: 12 },
  splits: [
    { dealKind: "LEASE", payerSide: "TENANT", partyTypeId: "pt_broker", ratioBp: 4000 },
    { dealKind: "LEASE", payerSide: "TENANT", partyTypeId: "pt_platform", ratioBp: 4000 },
    { dealKind: "LEASE", payerSide: "TENANT", partyTypeId: "pt_store", ratioBp: 600 },
    { dealKind: "LEASE", payerSide: "TENANT", partyTypeId: "pt_interpreter", ratioBp: 1400 },
    { dealKind: "LEASE", payerSide: "LANDLORD", partyTypeId: "pt_broker", ratioBp: 6000 },
    { dealKind: "LEASE", payerSide: "LANDLORD", partyTypeId: "pt_platform", ratioBp: 4000 },
  ],
  rounding: { mode: "FLOOR", unit: 1 },
  remainderPartyTypeId: "pt_platform",
  partyTypes: {
    pt_broker: { code: "BROKER", resolver: "OFFICE" },
    pt_platform: { code: "PLATFORM", resolver: "PLATFORM" },
    pt_store: { code: "STORE", resolver: "ATTRIBUTED_STORE" },
    pt_interpreter: { code: "INTERPRETER", resolver: "ASSIGNED_INTERPRETER" },
  },
};

const lease = (deposit: number, monthly: number, extra: Partial<FeeInput> = {}): FeeInput => ({
  dealKind: "LEASE", deposit: B(deposit), monthlyRent: B(monthly), annualRent: null, salePrice: null, propertyClass: "HOUSING",
  paySides: ["TENANT", "LANDLORD"], agreedRateBp: {}, brokerVatBp: null, ...extra,
});
const sale = (price: number, extra: Partial<FeeInput> = {}): FeeInput => ({
  dealKind: "SALE", deposit: null, monthlyRent: null, annualRent: null, salePrice: B(price), propertyClass: "HOUSING",
  paySides: ["BUYER", "SELLER"], agreedRateBp: {}, brokerVatBp: null, ...extra,
});
const fee = (i: FeeInput, s = OWNER) => computeBrokerageFee(s, i).sides[0]!;
const code = (fn: () => unknown) => {
  try {
    fn();
    return null;
  } catch (e) {
    if (e instanceof ApiError) return `${e.status}:${e.code}`;
    throw e;
  }
};
const sources = { storeId: "store_1", officeId: "office_1", interpreterId: "user_interp" };
const payeeOf = (id: string) => resolvePayee(OWNER.partyTypes[id]!.resolver, sources);

describe("worked example (HANDOFF): deposit 10,000,000 + monthly 650,000", () => {
  it("→ 75,000,000 → 0.4% = 300,000 (cap 300,000) → tenant side 120,000 / 120,000 / 18,000 / 42,000", () => {
    const r = computeBrokerageFee(OWNER, lease(10_000_000, 650_000));
    expect(r.transaction.amount).toBe(B(75_000_000));
    const t = r.sides.find((s) => s.side === "TENANT")!;
    expect(t).toMatchObject({ rateAppliedBp: 40, maxRateBp: 40, capAmount: B(300_000), fee: B(300_000), capApplied: false, status: "OK", source: "RULES" });
    const rows = OWNER.splits.filter((s) => s.payerSide === "TENANT");
    const shares = splitFee(t.fee, rows, OWNER.rounding, OWNER.remainderPartyTypeId, payeeOf);
    expect(Object.fromEntries(shares.map((s) => [s.partyTypeId, Number(s.amount)]))).toEqual({ pt_broker: 120_000, pt_platform: 120_000, pt_store: 18_000, pt_interpreter: 42_000 });
    expect(shares.find((s) => s.partyTypeId === "pt_store")).toMatchObject({ accountKind: "STORE", accountId: "store_1" });
    expect(shares.find((s) => s.partyTypeId === "pt_platform")).toMatchObject({ accountKind: null, accountId: null });
    const l = r.sides.find((s) => s.side === "LANDLORD")!;
    const ls = splitFee(l.fee, OWNER.splits.filter((s) => s.payerSide === "LANDLORD"), OWNER.rounding, OWNER.remainderPartyTypeId, payeeOf);
    expect(ls.map((s) => Number(s.amount))).toEqual([180_000, 120_000]);
    expect(t.lines.join("\n")).toContain("75,000,000원");
    expect(r.transaction.lines[0]).toBe("거래금액: 보증금 10,000,000원 + 월세 650,000원 × 100 = 75,000,000원");
  });
});

describe("brackets: edges (min inclusive, max exclusive) and caps", () => {
  const cases: [string, number, number, number | null, number][] = [
    // [label, amount, rateBp, cap, expected fee]
    ["lease 49,999,999", 49_999_999, 50, 200_000, 200_000], // 249,999 → cap
    ["lease 50,000,000", 50_000_000, 40, 300_000, 200_000],
    ["lease 99,999,999", 99_999_999, 40, 300_000, 300_000], // 399,999 → cap
    ["lease 100,000,000", 100_000_000, 30, null, 300_000],
    ["lease 299,999,999", 299_999_999, 30, null, 899_999],
    ["lease 300,000,000", 300_000_000, 40, null, 1_200_000],
    ["lease 599,999,999", 599_999_999, 40, null, 2_399_999],
  ];
  for (const [label, amount, rate, cap, expected] of cases) {
    it(label, () => {
      const f = fee(lease(amount, 0, { paySides: ["TENANT"] }));
      expect(f.transactionAmount).toBe(B(amount));
      expect([f.rateAppliedBp, f.capAmount === null ? null : Number(f.capAmount), Number(f.fee)]).toEqual([rate, cap, expected]);
    });
  }
  it("lease 600,000,000 is negotiable (0.8% 이내): agreed rate required", () => {
    expect(code(() => fee(lease(600_000_000, 0, { paySides: ["TENANT"] })))).toBe("422:AGREED_RATE_REQUIRED");
    expect(Number(fee(lease(600_000_000, 0, { paySides: ["TENANT"], agreedRateBp: { TENANT: 80 } })).fee)).toBe(4_800_000);
  });
  const saleCases: [number, number, number][] = [
    [49_999_999, 60, 250_000], // 299,999 → cap 250,000
    [50_000_000, 50, 250_000],
    [199_999_999, 50, 800_000], // 999,999 → cap 800,000
    [200_000_000, 40, 800_000],
    [599_999_999, 40, 2_399_999],
    [600_000_000, 50, 3_000_000],
    [899_999_999, 50, 4_499_999],
  ];
  for (const [amount, rate, expected] of saleCases) {
    it(`sale ${amount}`, () => {
      const f = fee(sale(amount, { paySides: ["BUYER"] }));
      expect([f.rateAppliedBp, Number(f.fee)]).toEqual([rate, expected]);
    });
  }
  it("sale ≥ 900,000,000: 0.9% 이내 협의", () => {
    expect(code(() => fee(sale(900_000_000, { paySides: ["BUYER"] })))).toBe("422:AGREED_RATE_REQUIRED");
    expect(code(() => fee(sale(900_000_000, { paySides: ["BUYER"], agreedRateBp: { BUYER: 91 } })))).toBe("422:AGREED_RATE_EXCEEDS_MAX");
    const f = fee(sale(900_000_000, { paySides: ["BUYER"], agreedRateBp: { BUYER: 50 } }));
    expect([f.rateAppliedBp, f.maxRateBp, f.agreedRateBp, Number(f.fee)]).toEqual([50, 90, 50, 4_500_000]);
    expect(f.lines.join("\n")).toContain("합의 요율 0.5% (상한 0.9%)");
  });
  it("non-negotiable bracket: an agreed rate below the maximum is used; above → 422; the cap still applies", () => {
    expect(Number(fee(lease(10_000_000, 650_000, { paySides: ["TENANT"], agreedRateBp: { TENANT: 30 } })).fee)).toBe(225_000);
    expect(code(() => fee(lease(10_000_000, 650_000, { paySides: ["TENANT"], agreedRateBp: { TENANT: 41 } })))).toBe("422:AGREED_RATE_EXCEEDS_MAX");
    expect(fee(lease(99_999_999, 0, { paySides: ["TENANT"], agreedRateBp: { TENANT: 40 } }))).toMatchObject({ fee: B(300_000), capApplied: true });
  });
  it("no matching bracket → BRACKET_MISSING with fee 0 (not an exception)", () => {
    const s = { ...OWNER, brackets: OWNER.brackets.filter((b) => b.propertyClass !== "OTHER") };
    expect(fee(lease(10_000_000, 650_000, { propertyClass: "OTHER" }), s)).toMatchObject({ status: "BRACKET_MISSING", fee: B(0) });
  });
  it("findBracket respects class and deal kind", () => {
    expect(findBracket(OWNER.brackets, "HOUSING", "LEASE", B(0))?.rateBp).toBe(50);
    expect(findBracket(OWNER.brackets, "OFFICETEL", "SALE", B(5_000_000_000))?.rateBp).toBe(50);
  });
});

describe("rent conversion: ×100, below the threshold ×70; 연세", () => {
  it("exactly 50,000,000 with ×100 stays ×100; 49,999,900 → ×70", () => {
    const a = computeTransactionAmount(OWNER, { dealKind: "LEASE", deposit: B(0), monthlyRent: B(500_000), annualRent: null, salePrice: null });
    expect(a.amount).toBe(B(50_000_000));
    expect(a.basis.fallbackApplied).toBe(false);
    const b = computeTransactionAmount(OWNER, { dealKind: "LEASE", deposit: B(0), monthlyRent: B(499_999), annualRent: null, salePrice: null });
    expect(b.amount).toBe(B(34_999_930));
    expect(b.basis).toMatchObject({ fallbackApplied: true, multiplier: 70 });
    expect(b.lines[0]).toContain("50,000,000원 미만이므로 × 70 적용");
    expect(Number(fee(lease(0, 499_999, { paySides: ["TENANT"] })).fee)).toBe(174_999); // 0.5% of 34,999,930 = 174,999.65 → floor
  });
  it("deposit 1,000,000 + monthly 850,000 → 86,000,000 (×100) → 0.4% = 344,000 → cap 300,000", () => {
    expect(fee(lease(1_000_000, 850_000))).toMatchObject({ transactionAmount: B(86_000_000), fee: B(300_000), capApplied: true });
  });
  it("전세 (no monthly rent) → deposit", () => {
    expect(computeTransactionAmount(OWNER, { dealKind: "LEASE", deposit: B(150_000_000), monthlyRent: null, annualRent: null, salePrice: null }).amount).toBe(B(150_000_000));
  });
  it("연세 7,800,000 → 월세 650,000 → same as the worked example; remainder of the division is floored", () => {
    const r = computeBrokerageFee(OWNER, { ...lease(10_000_000, 0), monthlyRent: null, annualRent: B(7_800_000) });
    expect(r.transaction.amount).toBe(B(75_000_000));
    expect(r.transaction.basis).toMatchObject({ annualRent: B(7_800_000), annualRentDivisor: 12, monthlyRent: B(650_000) });
    expect(r.transaction.lines[0]).toBe("연세 7,800,000원 ÷ 12 = 월세 650,000원 (원 미만 절사)");
    const odd = computeTransactionAmount(OWNER, { dealKind: "LEASE", deposit: B(10_000_000), monthlyRent: null, annualRent: B(7_800_011), salePrice: null });
    expect(odd.basis.monthlyRent).toBe(B(650_000));
  });
  it("divisor is data: a version with divisor 10 converts differently; a snapshot without it refuses 연세", () => {
    const s10 = { ...OWNER, rentFormula: { ...OWNER.rentFormula, annualRentDivisor: 10 } };
    expect(computeTransactionAmount(s10, { dealKind: "LEASE", deposit: B(0), monthlyRent: null, annualRent: B(6_000_000), salePrice: null }).amount).toBe(B(60_000_000));
    const old = { ...OWNER, rentFormula: { monthlyMultiplier: 100, fallbackMultiplier: 70, fallbackThreshold: 50_000_000 } };
    expect(code(() => computeTransactionAmount(old, { dealKind: "LEASE", deposit: B(0), monthlyRent: null, annualRent: B(1), salePrice: null }))).toBe("422:ANNUAL_RENT_NOT_SUPPORTED");
    expect(code(() => computeTransactionAmount(OWNER, { dealKind: "LEASE", deposit: B(0), monthlyRent: B(1), annualRent: B(1), salePrice: null }))).toBe("400:RENT_BOTH_GIVEN");
  });
  it("multipliers / threshold are data", () => {
    const s = { ...OWNER, rentFormula: { ...OWNER.rentFormula, monthlyMultiplier: 120, fallbackThreshold: 10 } };
    expect(computeTransactionAmount(s, { dealKind: "LEASE", deposit: B(10_000_000), monthlyRent: B(650_000), annualRent: null, salePrice: null }).amount).toBe(B(88_000_000));
  });
});

describe("property classes", () => {
  it("HOUSING: 아파트·단독·다세대·다가구; OFFICETEL only when qualified; OTHER: 상가·토지·unqualified officetel", () => {
    for (const objType of ["APT", "HOUSE", "MULTIPLEX", "MULTI_HOUSEHOLD"]) expect(resolvePropertyClass({ objType, ptype: null }, null)).toBe("HOUSING");
    for (const objType of ["SHOP", "ACCOMMODATION", "LAND"]) expect(resolvePropertyClass({ objType, ptype: null }, null)).toBe("OTHER");
    for (const ptype of ["shop", "accommodation", "land"]) expect(resolvePropertyClass({ objType: null, ptype }, null)).toBe("OTHER");
    expect(resolvePropertyClass({ objType: "OFFICETEL", ptype: null }, true)).toBe("OFFICETEL");
    expect(resolvePropertyClass({ objType: "OFFICETEL", ptype: null }, false)).toBe("OTHER");
    expect(resolvePropertyClass({ objType: "OFFICETEL", ptype: null }, null)).toBe("OTHER");
    expect(resolvePropertyClass({ objType: "SHOP", ptype: null }, null)).toBe("OTHER");
    expect(resolvePropertyClass({ objType: "LAND", ptype: null }, null)).toBe("OTHER");
    expect(resolvePropertyClass({ objType: null, ptype: "officetel" }, true)).toBe("OFFICETEL");
    expect(resolvePropertyClass({ objType: null, ptype: "apt" }, null)).toBe("HOUSING");
    expect(resolvePropertyClass({ objType: null, ptype: null }, null)).toBeNull();
  });
  it("officetel suggestion uses the version's area (decimal string, no floats)", () => {
    expect(suggestOfficetelQualified("85", 85)).toBe(true);
    expect(suggestOfficetelQualified("85.00", 85)).toBe(true);
    expect(suggestOfficetelQualified("85.01", 85)).toBe(false);
    expect(suggestOfficetelQualified("33.5", 85)).toBe(true);
    expect(suggestOfficetelQualified(null, 85)).toBeNull();
    expect(suggestOfficetelQualified("40", null)).toBeNull();
  });
  it("OFFICETEL: 0.5% sale / 0.4% lease, no cap; OTHER: 0.9% 이내 협의", () => {
    expect(fee(sale(1_000_000_000, { propertyClass: "OFFICETEL" }))).toMatchObject({ rateAppliedBp: 50, fee: B(5_000_000), capApplied: false });
    expect(fee(lease(10_000_000, 650_000, { propertyClass: "OFFICETEL" }))).toMatchObject({ rateAppliedBp: 40, fee: B(300_000) });
    expect(fee(lease(200_000_000, 0, { propertyClass: "OFFICETEL" }))).toMatchObject({ fee: B(800_000), capAmount: null });
    expect(code(() => fee(lease(10_000_000, 650_000, { propertyClass: "OTHER" })))).toBe("422:AGREED_RATE_REQUIRED");
    expect(fee(lease(10_000_000, 650_000, { propertyClass: "OTHER", agreedRateBp: { TENANT: 90 }, paySides: ["TENANT"] }))).toMatchObject({ fee: B(675_000), rateAppliedBp: 90 });
  });
});

describe("paying sides", () => {
  it("BOTH → both sides of the deal kind; single side must belong to the deal kind", () => {
    expect(paySidesOf("LEASE", "BOTH")).toEqual(["TENANT", "LANDLORD"]);
    expect(paySidesOf("SALE", "SELLER")).toEqual(["SELLER"]);
    expect(code(() => paySidesOf("SALE", "TENANT"))).toBe("400:FEE_COLLECTED_FROM_INVALID");
  });
  it("only the paying side gets a fee; the other side's agreed rate is not needed", () => {
    const r = computeBrokerageFee(OWNER, lease(10_000_000, 650_000, { paySides: ["TENANT"] }));
    expect(r.sides.map((s) => s.side)).toEqual(["TENANT"]);
  });
});

describe("split exactness, remainder, VAT", () => {
  it("Σ shares = fee; the rounding remainder goes to the remainder party (platform) as a separate row", () => {
    const rows = OWNER.splits.filter((s) => s.payerSide === "TENANT");
    const shares = splitFee(B(300_001), rows, OWNER.rounding, OWNER.remainderPartyTypeId, payeeOf);
    expect(shares.reduce((a, s) => a + s.amount, B(0))).toBe(B(300_001));
    const rem = shares.filter((s) => s.isRemainder);
    expect(rem).toHaveLength(1);
    expect(rem[0]).toMatchObject({ partyTypeId: "pt_platform", amount: B(1), ratioBp: 0, accountId: null });
    for (const total of [1, 7, 99, 174_999, 249_999, 1_234_567]) {
      expect(splitFee(B(total), rows, OWNER.rounding, OWNER.remainderPartyTypeId, payeeOf).reduce((a, s) => a + s.amount, B(0))).toBe(B(total));
    }
  });
  it("explicit payee on a row (override) wins over the resolver", () => {
    const shares = splitFee(B(100), [{ partyTypeId: "pt_interpreter", ratioBp: 10000, accountKind: "USER", accountId: "u_manual" }], OWNER.rounding, OWNER.remainderPartyTypeId, payeeOf);
    expect(shares[0]).toMatchObject({ accountKind: "USER", accountId: "u_manual", amount: B(100) });
  });
  it("broker VAT is computed on top and is NOT part of the split base", () => {
    const t = fee(lease(10_000_000, 650_000, { brokerVatBp: 1000 }));
    expect([Number(t.fee), Number(t.vatAmount)]).toEqual([300_000, 30_000]);
    const shares = splitFee(t.fee, OWNER.splits.filter((s) => s.payerSide === "TENANT"), OWNER.rounding, OWNER.remainderPartyTypeId, payeeOf);
    expect(shares.reduce((a, s) => a + s.amount, B(0))).toBe(B(300_000));
    expect(t.lines.join("\n")).toContain("부가세 10%: 30,000원");
  });
  it("manual fee (override) replaces the computed fee and skips the agreed-rate checks", () => {
    const f = fee(lease(10_000_000, 650_000, { propertyClass: "OTHER", paySides: ["TENANT"], manualFees: { TENANT: B(500_000) } }));
    expect(f).toMatchObject({ source: "OVERRIDE", fee: B(500_000), rateAppliedBp: null });
  });
  it("unresolved payee (no interpreter assigned) keeps accountId null", () => {
    const p = resolvePayee("ASSIGNED_INTERPRETER", { ...sources, interpreterId: null });
    expect(p).toEqual({ accountKind: null, accountId: null });
  });
});

describe("share status", () => {
  it("ESTIMATED → PAYABLE → IN_PAYOUT → PAID; RETAINED / UNRESOLVED by resolver", () => {
    const paid = new Date();
    expect(shareStatus({ resolver: "OFFICE", accountId: "o", paymentCompletedAt: null, payout: null })).toBe("ESTIMATED");
    expect(shareStatus({ resolver: "OFFICE", accountId: "o", paymentCompletedAt: paid, payout: null })).toBe("PAYABLE");
    expect(shareStatus({ resolver: "OFFICE", accountId: "o", paymentCompletedAt: paid, payout: { status: "PENDING" } })).toBe("IN_PAYOUT");
    expect(shareStatus({ resolver: "OFFICE", accountId: "o", paymentCompletedAt: paid, payout: { status: "PAID" } })).toBe("PAID");
    expect(shareStatus({ resolver: "PLATFORM", accountId: null, paymentCompletedAt: paid, payout: null })).toBe("RETAINED");
    expect(shareStatus({ resolver: "ASSIGNED_INTERPRETER", accountId: null, paymentCompletedAt: paid, payout: null })).toBe("UNRESOLVED");
    expect(shareStatus({ resolver: "ASSIGNED_INTERPRETER", accountId: null, note: UNRESOLVED_TO_PLATFORM, paymentCompletedAt: paid, payout: null })).toBe("RETAINED");
  });
});

describe("unresolved shares (owner decision 2026-12-05)", () => {
  const rows = OWNER.splits.filter((s) => s.payerSide === "TENANT");
  const resolverOf = (id: string) => ({ pt_broker: "OFFICE", pt_platform: "PLATFORM", pt_store: "ATTRIBUTED_STORE", pt_interpreter: "ASSIGNED_INTERPRETER" })[id];
  const payeeOf = (id: string) => resolvePayee(resolverOf(id)!, { officeId: "o1", storeId: null, interpreterId: null });
  it("REMAINDER_PARTY: shares without payee keep party + amount, no account, note UNRESOLVED_TO_PLATFORM; Σ unchanged", () => {
    const out = splitFee(B(220_000), rows, OWNER.rounding, "pt_platform", payeeOf, { unresolvedShareTo: "REMAINDER_PARTY", resolverOf });
    expect(out.map((s) => [s.partyTypeId, Number(s.amount), s.accountId, s.note])).toEqual([
      ["pt_broker", 88_000, "o1", null], ["pt_platform", 88_000, null, null], ["pt_store", 13_200, null, UNRESOLVED_TO_PLATFORM], ["pt_interpreter", 30_800, null, UNRESOLVED_TO_PLATFORM],
    ]);
    expect(out.reduce((a, s) => a + s.amount, B(0))).toBe(B(220_000));
  });
  it("HOLD (and legacy snapshots without the field): no note → UNRESOLVED", () => {
    const out = splitFee(B(220_000), rows, OWNER.rounding, "pt_platform", payeeOf, { unresolvedShareTo: "HOLD", resolverOf });
    expect(out.every((s) => s.note === null)).toBe(true);
    expect(unresolvedShareRule(OWNER)).toBe("HOLD");
    expect(unresolvedShareRule({ unresolvedShareTo: "REMAINDER_PARTY" })).toBe("REMAINDER_PARTY");
    expect(splitFee(B(1000), rows, OWNER.rounding, "pt_platform", payeeOf).every((s) => s.note === null)).toBe(true);
  });
});

describe("statutory max fee (override warning yardstick)", () => {
  it("max rate × amount, capped; null without bracket", () => {
    const base = { dealKind: "LEASE" as const, deposit: B(10_000_000), monthlyRent: B(650_000), annualRent: null, salePrice: null, propertyClass: "HOUSING" as const };
    expect(statutoryMaxFee(OWNER, base)).toBe(B(300_000)); // 75M × 0.4% = 300,000 = cap
    expect(statutoryMaxFee(OWNER, { ...base, deposit: B(30_000_000), monthlyRent: B(250_000) })).toBe(B(220_000)); // 55M × 0.4%
    expect(statutoryMaxFee(OWNER, { ...base, dealKind: "SALE", deposit: null, monthlyRent: null, salePrice: B(1_000_000_000) })).toBe(B(9_000_000)); // negotiable → max rate
    expect(statutoryMaxFee({ ...OWNER, brackets: [] }, base)).toBeNull();
  });
});

describe("KST months", () => {
  it("last instant of the month is 23:59:59.999 KST", () => {
    expect(kstMonthOf(new Date("2026-12-31T23:59:59.999+09:00"))).toBe("2026-12");
    expect(kstMonthOf(new Date("2027-01-01T00:00:00.000+09:00"))).toBe("2027-01");
    expect(kstMonthOf(new Date("2026-11-30T15:00:00.000Z"))).toBe("2026-12");
    expect(kstDateOf(new Date("2026-11-30T14:59:59.999Z"))).toBe("2026-11-30");
    const r = kstMonthRange("2026-12");
    expect(r.start.toISOString()).toBe("2026-11-30T15:00:00.000Z");
    expect(r.end.toISOString()).toBe("2026-12-31T15:00:00.000Z");
    expect(nextMonth("2026-12")).toBe("2027-01");
  });
  it("due date = next month's dueDay, weekend kept with a note", () => {
    expect(payoutDueDate("2026-11", 5)).toMatchObject({ date: "2026-12-05", weekend: true }); // Saturday
    expect(payoutDueDate("2026-12", 5)).toMatchObject({ date: "2027-01-05", weekend: false });
    expect(payoutDueDate("2026-12", 10).date).toBe("2027-01-10");
  });
  it("pct formatting is integer-only", () => {
    expect([pct(40), pct(5), pct(125), pct(100), pct(90)]).toEqual(["0.4%", "0.05%", "1.25%", "1%", "0.9%"]);
  });
});
