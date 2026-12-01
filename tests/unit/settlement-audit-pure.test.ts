/**
 * Settlement audit (2026-12-01) — pure checks of splitAmount / applyRounding / validators against HANDOFF 3.6 / 4장.
 * Initial values are passed as DATA (mirrors of the migration seed), never read from settlement code.
 * The "reference oracle" helpers below are test-only: the real W4 engine must produce the same numbers.
 */
import { describe, expect, it } from "vitest";
import { ApiError } from "@/server/errors";
import { applyRounding } from "@/server/settlement/rounding";
import { splitAmount, SplitError } from "@/server/settlement/split";
import {
  feeRuleWarnings,
  partyTypeMap,
  validateFeeRuleContent,
  validateProductSplitRows,
  validateSplitRules,
  type FeeRuleContent,
  type PartyTypeInfo,
  type ProductSplitRowInput,
} from "@/server/settlement/validate";

const n = (x: number | string) => BigInt(x);
const FLOOR1 = { mode: "FLOOR" as const, unit: 1 };
const sum = (rows: { amount: bigint }[]) => rows.reduce((a, r) => a + r.amount, n(0));

// seed mirror (prisma/migrations/20261201090000_revenue_split_flexible)
const PARTIES: PartyTypeInfo[] = [
  { id: "pt_broker", code: "BROKER", nameKo: "공인중개사", active: true, resolver: "OFFICE" },
  { id: "pt_platform", code: "PLATFORM", nameKo: "플랫폼", active: true, resolver: "PLATFORM" },
  { id: "pt_store", code: "STORE", nameKo: "QR매장", active: true, resolver: "ATTRIBUTED_STORE" },
  { id: "pt_interpreter", code: "INTERPRETER", nameKo: "통역원", active: true, resolver: "ASSIGNED_INTERPRETER" },
  { id: "pt_supplier", code: "SUPPLIER", nameKo: "판매자·여행사·광고주", active: true, resolver: "PRODUCT_SUPPLIER" },
];
const SEED: FeeRuleContent = {
  brackets: [{ propertyClass: "HOUSING", dealKind: "LEASE", minAmount: n(50_000_000), maxAmount: n(100_000_000), rateBp: 40, capAmount: n(300_000), note: null }],
  rentFormula: { monthlyMultiplier: 100, fallbackMultiplier: 70, fallbackThreshold: n(50_000_000) },
  splits: [
    { dealKind: "LEASE", payerSide: "TENANT", partyTypeId: "pt_broker", ratioBp: 4000 },
    { dealKind: "LEASE", payerSide: "TENANT", partyTypeId: "pt_platform", ratioBp: 4000 },
    { dealKind: "LEASE", payerSide: "TENANT", partyTypeId: "pt_store", ratioBp: 600 },
    { dealKind: "LEASE", payerSide: "TENANT", partyTypeId: "pt_interpreter", ratioBp: 1400 },
    { dealKind: "LEASE", payerSide: "LANDLORD", partyTypeId: "pt_broker", ratioBp: 6000 },
    { dealKind: "LEASE", payerSide: "LANDLORD", partyTypeId: "pt_platform", ratioBp: 4000 },
  ],
  incentive: { consultAmount: n(10000), minGuaranteeAmount: n(10000), payConsultOnlyCases: true, partyTypeId: "pt_store" },
  rounding: { mode: "FLOOR", unit: 1 },
  remainderPartyTypeId: "pt_platform",
};

function errCode(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    if (e instanceof ApiError || e instanceof SplitError) return e.code;
    throw e;
  }
}

// ── test-only reference oracle for the W4 engine (data-driven: every number comes from `c`) ──
function rentTxAmount(c: FeeRuleContent, deposit: bigint, monthly: bigint): bigint {
  const t = deposit + monthly * BigInt(c.rentFormula.monthlyMultiplier);
  return t < c.rentFormula.fallbackThreshold ? deposit + monthly * BigInt(c.rentFormula.fallbackMultiplier) : t;
}
function brokerageFee(c: FeeRuleContent, cls: string, kind: string, tx: bigint): bigint | null {
  const b = c.brackets.find((x) => x.propertyClass === cls && x.dealKind === kind && tx >= x.minAmount && (x.maxAmount === null || tx < x.maxAmount));
  if (!b) return null;
  const fee = applyRounding(tx * BigInt(b.rateBp), c.rounding);
  return b.capAmount !== null && fee > b.capAmount ? b.capAmount : fee;
}
function storeIncentive(c: FeeRuleContent, storeShare: bigint) {
  const consult = c.incentive.consultAmount;
  const contractTotal = storeShare > c.incentive.minGuaranteeAmount ? storeShare : c.incentive.minGuaranteeAmount;
  const contractRest = contractTotal - consult > n(0) ? contractTotal - consult : n(0);
  return { consult, contractRest, total: consult + contractRest };
}
const sideRows = (c: FeeRuleContent, kind: string, side: string) => c.splits.filter((s) => s.dealKind === kind && s.payerSide === side);

describe("(7) worked example — deposit 10,000,000 + monthly 650,000", () => {
  it("tx 75,000,000 → fee 300,000 → 120,000/120,000/18,000/42,000 → incentive 10,000 + 8,000", () => {
    const tx = rentTxAmount(SEED, n(10_000_000), n(650_000));
    expect(tx).toBe(n(75_000_000));
    const fee = brokerageFee(SEED, "HOUSING", "LEASE", tx)!;
    expect(fee).toBe(n(300_000));
    const out = splitAmount(fee, sideRows(SEED, "LEASE", "TENANT"), SEED.rounding, SEED.remainderPartyTypeId);
    expect(Object.fromEntries(out.map((r) => [r.partyTypeId, r.amount]))).toEqual({
      pt_broker: n(120_000), pt_platform: n(120_000), pt_store: n(18_000), pt_interpreter: n(42_000),
    });
    expect(sum(out)).toBe(fee);
    const storeShare = out.find((r) => r.partyTypeId === SEED.incentive.partyTypeId)!.amount;
    expect(storeIncentive(SEED, storeShare)).toEqual({ consult: n(10_000), contractRest: n(8_000), total: n(18_000) });
  });
  it("landlord side of the same deal: 180,000 / 120,000", () => {
    const out = splitAmount(n(300_000), sideRows(SEED, "LEASE", "LANDLORD"), SEED.rounding, SEED.remainderPartyTypeId);
    expect(out.map((r) => [r.partyTypeId, r.amount])).toEqual([["pt_broker", n(180_000)], ["pt_platform", n(120_000)]]);
  });
});

describe("(7) small case — deposit 1,000,000 + monthly 300,000", () => {
  it("×100 = 31,000,000 < 50M → ×70 = 22,000,000; no seeded bracket below 50M (조례 미확정)", () => {
    expect(rentTxAmount(SEED, n(1_000_000), n(300_000))).toBe(n(22_000_000));
    expect(brokerageFee(SEED, "HOUSING", "LEASE", n(22_000_000))).toBeNull();
  });
  it("min guarantee: store share below 10,000 → contract remainder 0, total 10,000", () => {
    // hypothetical fee 100,000 (bracket not seeded) → store 6% = 6,000
    const out = splitAmount(n(100_000), sideRows(SEED, "LEASE", "TENANT"), SEED.rounding, SEED.remainderPartyTypeId);
    const storeShare = out.find((r) => r.partyTypeId === "pt_store")!.amount;
    expect(storeShare).toBe(n(6_000));
    expect(storeIncentive(SEED, storeShare)).toEqual({ consult: n(10_000), contractRest: n(0), total: n(10_000) });
  });
  it("boundary: store share exactly 10,000 → remainder 0; 10,001 → 1", () => {
    expect(storeIncentive(SEED, n(10_000)).contractRest).toBe(n(0));
    expect(storeIncentive(SEED, n(10_001)).contractRest).toBe(n(1));
  });
  it("rent threshold boundary: exactly 50,000,000 stays ×100 (미만 only)", () => {
    expect(rentTxAmount(SEED, n(0), n(500_000))).toBe(n(50_000_000));
    expect(rentTxAmount(SEED, n(0), n(499_999))).toBe(n(34_999_930));
  });
});

describe("(3) changing settings changes results", () => {
  it("add a party type (추천인 5%) → new row, platform share shrinks", () => {
    const parties = partyTypeMap([...PARTIES, { id: "pt_ref", code: "REFERRER", nameKo: "추천인", active: true, resolver: "MANUAL" }]);
    const rows = [
      { dealKind: "LEASE" as const, payerSide: "TENANT" as const, partyTypeId: "pt_broker", ratioBp: 4000 },
      { dealKind: "LEASE" as const, payerSide: "TENANT" as const, partyTypeId: "pt_platform", ratioBp: 3500 },
      { dealKind: "LEASE" as const, payerSide: "TENANT" as const, partyTypeId: "pt_store", ratioBp: 600 },
      { dealKind: "LEASE" as const, payerSide: "TENANT" as const, partyTypeId: "pt_interpreter", ratioBp: 1400 },
      { dealKind: "LEASE" as const, payerSide: "TENANT" as const, partyTypeId: "pt_ref", ratioBp: 500 },
    ];
    expect(errCode(() => validateSplitRules(rows, parties))).toBeNull();
    const out = splitAmount(n(300_000), rows, FLOOR1, "pt_platform");
    expect(out.find((r) => r.partyTypeId === "pt_ref")!.amount).toBe(n(15_000));
    expect(out.find((r) => r.partyTypeId === "pt_platform")!.amount).toBe(n(105_000));
    expect(sum(out)).toBe(n(300_000));
  });
  it("change incentive settings → oracle follows (consult 20,000 / min 30,000)", () => {
    const c = { ...SEED, incentive: { ...SEED.incentive, consultAmount: n(20_000), minGuaranteeAmount: n(30_000) } };
    expect(storeIncentive(c, n(18_000))).toEqual({ consult: n(20_000), contractRest: n(10_000), total: n(30_000) });
  });
  it("change rent formula (×120 / ×80, threshold 40M) → tx follows", () => {
    const c = { ...SEED, rentFormula: { monthlyMultiplier: 120, fallbackMultiplier: 80, fallbackThreshold: n(40_000_000) } };
    expect(rentTxAmount(c, n(10_000_000), n(650_000))).toBe(n(88_000_000));
  });
  it("rounding unit 10원 + remainder → another party", () => {
    const out = splitAmount(n(123_457), sideRows(SEED, "LEASE", "TENANT"), { mode: "FLOOR", unit: 10 }, "pt_broker");
    expect(sum(out)).toBe(n(123_457));
    expect(out.find((r) => r.isRemainder)!.partyTypeId).toBe("pt_broker");
  });
  it("commerce FIXED mode: platform 5,000원 on 120,000 → supplier 115,000", () => {
    const r = validateProductSplitRows([{ partyTypeId: "pt_platform", accountKind: null, accountId: null, mode: "FIXED", valueBp: null, amountWon: n(5000) }], partyTypeMap(PARTIES), n(120_000));
    expect(r.supplierRemainder.amountAtPrice).toBe(n(115_000));
  });
});

describe("(5) save validation", () => {
  const P = partyTypeMap(PARTIES);
  const row = (o: Partial<ProductSplitRowInput>): ProductSplitRowInput => ({ partyTypeId: "pt_platform", accountKind: null, accountId: null, mode: "PCT", valueBp: 1000, amountWon: null, ...o });
  it("split sum 99.99% / 100.01% rejected", () => {
    const low = SEED.splits.map((s) => (s.partyTypeId === "pt_interpreter" && s.payerSide === "TENANT" ? { ...s, ratioBp: 1399 } : s));
    const high = SEED.splits.map((s) => (s.partyTypeId === "pt_interpreter" && s.payerSide === "TENANT" ? { ...s, ratioBp: 1401 } : s));
    expect(errCode(() => validateSplitRules(low, P))).toBe("SPLIT_SUM_INVALID");
    expect(errCode(() => validateSplitRules(high, P))).toBe("SPLIT_SUM_INVALID");
  });
  it("FIXED > price rejected, FIXED == price accepted (supplier 0)", () => {
    expect(errCode(() => validateProductSplitRows([row({ mode: "FIXED", valueBp: null, amountWon: n(120_001) })], P, n(120_000)))).toBe("FEE_SPLIT_EXCEEDS");
    expect(validateProductSplitRows([row({ mode: "FIXED", valueBp: null, amountWon: n(120_000) })], P, n(120_000)).supplierRemainder.amountAtPrice).toBe(n(0));
  });
  it("PCT + FIXED combined over price rejected (90% + 12,001원 on 120,000)", () => {
    expect(errCode(() => validateProductSplitRows([row({ valueBp: 9000 }), row({ partyTypeId: "pt_store", mode: "FIXED", valueBp: null, amountWon: n(12_001) })], P, n(120_000)))).toBe("FEE_SPLIT_EXCEEDS");
  });
  it("PCT sum > 100% rejected even without price (template / ad)", () => {
    expect(errCode(() => validateProductSplitRows([row({ valueBp: 6000 }), row({ partyTypeId: "pt_store", valueBp: 4001 })], P, null))).toBe("FEE_SPLIT_EXCEEDS");
  });
  it("supplier row is not allowed (remainder is computed)", () => {
    expect(errCode(() => validateProductSplitRows([row({ partyTypeId: "pt_supplier" })], P, n(1000)))).toBe("SUPPLIER_ROW_NOT_ALLOWED");
  });
  it("SALE empty → saved with SALE_RULES_MISSING warning (not an error)", () => {
    expect(validateFeeRuleContent(SEED, P).warnings).toContain("SALE_RULES_MISSING");
    expect(feeRuleWarnings(SEED.splits)).toEqual(["SALE_RULES_MISSING"]);
  });
  it("SALE with only one side filled still warns", () => {
    const c = { ...SEED, splits: [...SEED.splits, { dealKind: "SALE" as const, payerSide: "BUYER" as const, partyTypeId: "pt_broker", ratioBp: 10000 }] };
    expect(validateFeeRuleContent(c, P).warnings).toContain("SALE_RULES_MISSING");
  });
});

describe("(6) splitAmount edge cases", () => {
  const tenant = sideRows(SEED, "LEASE", "TENANT");
  it("0원 → all zero, no remainder row", () => {
    const out = splitAmount(n(0), tenant, FLOOR1, "pt_platform");
    expect(sum(out)).toBe(n(0));
    expect(out.some((r) => r.isRemainder)).toBe(false);
  });
  it("1원 FLOOR → all shares 0, 1원 remainder to platform", () => {
    const out = splitAmount(n(1), tenant, FLOOR1, "pt_platform");
    expect(out.find((r) => r.isRemainder)).toMatchObject({ partyTypeId: "pt_platform", amount: n(1) });
    expect(sum(out)).toBe(n(1));
  });
  it("odd total 300,001 FLOOR → 120,000/120,000/18,000/42,000 + remainder 1 → platform", () => {
    const out = splitAmount(n(300_001), tenant, FLOOR1, "pt_platform");
    expect(out.filter((r) => !r.isRemainder).map((r) => r.amount)).toEqual([n(120_000), n(120_000), n(18_000), n(42_000)]);
    expect(out.find((r) => r.isRemainder)).toMatchObject({ partyTypeId: "pt_platform", amount: n(1) });
  });
  it("every total 0..20,000 FLOOR: exact sum, remainder < number of rows", () => {
    for (let t = 0; t <= 20_000; t++) {
      const out = splitAmount(n(t), tenant, FLOOR1, "pt_platform");
      expect(sum(out)).toBe(n(t));
      const rem = out.find((r) => r.isRemainder)?.amount ?? n(0);
      expect(rem < n(tenant.length)).toBe(true);
    }
  });
  it("huge total > 2^53 stays exact (BigInt)", () => {
    const t = n("123456789012345678901");
    const out = splitAmount(t, tenant, FLOOR1, "pt_platform");
    expect(sum(out)).toBe(t);
    expect(out[0]!.amount).toBe((t * n(4000)) / n(10000));
  });
  it("non-integer / number totals rejected", () => {
    expect(() => splitAmount(300000 as unknown as bigint, tenant, FLOOR1, "pt_platform")).toThrow();
  });
  it("ROUND at small totals: absorbed by the remainder party's own row, never negative", () => {
    for (let t = 0; t < 2000; t++) {
      const out = splitAmount(n(t), tenant, { mode: "ROUND", unit: 1 }, "pt_platform");
      expect(sum(out)).toBe(n(t));
      for (const r of out) expect(r.amount >= n(0)).toBe(true);
    }
  });
  // flipped after fix W1 (was: ROUNDING_OVERFLOW thrown for CEIL tiny totals / remainder party outside the group)
  it("CEIL tiny totals (1..9원) with seed ratios → no throw, exact sum, never negative (W1 fixed)", () => {
    for (let t = 1; t < 10; t++) {
      expect(errCode(() => splitAmount(n(t), tenant, { mode: "CEIL", unit: 1 }, "pt_platform"))).toBeNull();
      const out = splitAmount(n(t), tenant, { mode: "CEIL", unit: 1 }, "pt_platform");
      expect(sum(out)).toBe(n(t));
      for (const r of out) expect(r.amount >= n(0)).toBe(true);
    }
  });
  it("CEIL with remainder party NOT in the row group (remainder → 통역원, landlord rows) → no throw, exact sum (W1 fixed)", () => {
    expect(errCode(() => splitAmount(n(300_001), sideRows(SEED, "LEASE", "LANDLORD"), { mode: "CEIL", unit: 1 }, "pt_interpreter"))).toBeNull();
    const out = splitAmount(n(300_001), sideRows(SEED, "LEASE", "LANDLORD"), { mode: "CEIL", unit: 1 }, "pt_interpreter");
    expect(sum(out)).toBe(n(300_001));
  });
});
