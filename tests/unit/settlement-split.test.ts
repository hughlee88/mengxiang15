import { describe, expect, it } from "vitest";
import { applyRounding } from "@/server/settlement/rounding";
import { splitAmount, SplitError } from "@/server/settlement/split";
import { MoneyError } from "@/lib/money";

const n = (x: number) => BigInt(x);
const FLOOR1 = { mode: "FLOOR" as const, unit: 1 };

describe("applyRounding (numerator / 10000 by default)", () => {
  it("FLOOR / CEIL / ROUND at 1 won", () => {
    // 12345 × 600bp = 740.7 원
    expect(applyRounding(n(12345 * 600), FLOOR1)).toBe(n(740));
    expect(applyRounding(n(12345 * 600), { mode: "CEIL", unit: 1 })).toBe(n(741));
    expect(applyRounding(n(12345 * 600), { mode: "ROUND", unit: 1 })).toBe(n(741));
    // exactly .5 rounds half up
    expect(applyRounding(n(5), { mode: "ROUND", unit: 1 }, n(10))).toBe(n(1));
    expect(applyRounding(n(4), { mode: "ROUND", unit: 1 }, n(10))).toBe(n(0));
  });
  it("exact values are unchanged in every mode", () => {
    for (const mode of ["FLOOR", "CEIL", "ROUND"] as const) expect(applyRounding(n(300000 * 4000), { mode, unit: 1 })).toBe(n(120000));
  });
  it("units other than 1 won (10원 / 100원 단위)", () => {
    expect(applyRounding(n(1234567), { mode: "FLOOR", unit: 10 }, n(1))).toBe(n(1234560));
    expect(applyRounding(n(1234567), { mode: "CEIL", unit: 100 }, n(1))).toBe(n(1234600));
    expect(applyRounding(n(1234550), { mode: "ROUND", unit: 100 }, n(1))).toBe(n(1234600));
    expect(applyRounding(n(1234549), { mode: "ROUND", unit: 100 }, n(1))).toBe(n(1234500));
  });
  it("rejects negatives, bad units, non-bigint", () => {
    expect(() => applyRounding(n(-1), FLOOR1)).toThrow(MoneyError);
    expect(() => applyRounding(n(1), { mode: "FLOOR", unit: 0 })).toThrow(MoneyError);
    expect(() => applyRounding(n(1), { mode: "FLOOR", unit: 1.5 })).toThrow(MoneyError);
    expect(() => applyRounding(1 as unknown as bigint, FLOOR1)).toThrow(MoneyError);
    expect(() => applyRounding(n(1), FLOOR1, n(0))).toThrow(MoneyError);
  });
});

const sum = (rows: { amount: bigint }[]) => rows.reduce((a, r) => a + r.amount, n(0));

describe("splitAmount", () => {
  const tenant = [
    { partyTypeId: "a", ratioBp: 4000 },
    { partyTypeId: "rem", ratioBp: 4000 },
    { partyTypeId: "c", ratioBp: 600 },
    { partyTypeId: "d", ratioBp: 1400 },
  ];

  it("exact split has no remainder row", () => {
    const out = splitAmount(n(300000), tenant, FLOOR1, "rem");
    expect(out.map((r) => r.amount)).toEqual([n(120000), n(120000), n(18000), n(42000)]);
    expect(out.some((r) => r.isRemainder)).toBe(false);
  });

  it("FLOOR remainder goes to the remainder party; total is exact", () => {
    const out = splitAmount(n(123457), tenant, FLOOR1, "rem");
    expect(sum(out)).toBe(n(123457));
    const rem = out.find((r) => r.isRemainder)!;
    expect(rem.partyTypeId).toBe("rem");
    expect(rem.ratioBp).toBe(0);
    expect(rem.amount > n(0)).toBe(true);
  });

  it("unallocated ratio (sum < 10000bp) is part of the remainder", () => {
    const out = splitAmount(n(10000), [{ partyTypeId: "a", ratioBp: 1000 }], FLOOR1, "rem");
    expect(out).toEqual([
      { partyTypeId: "a", ratioBp: 1000, amount: n(1000), isRemainder: false },
      { partyTypeId: "rem", ratioBp: 0, amount: n(9000), isRemainder: true },
    ]);
  });

  it("CEIL over-allocation is taken back from the remainder party's own row", () => {
    const rows = [
      { partyTypeId: "a", ratioBp: 3333 },
      { partyTypeId: "b", ratioBp: 3333 },
      { partyTypeId: "rem", ratioBp: 3334 },
    ];
    const out = splitAmount(n(10001), rows, { mode: "CEIL", unit: 1 }, "rem");
    expect(sum(out)).toBe(n(10001));
    expect(out.every((r) => r.amount >= n(0))).toBe(true);
    expect(out.some((r) => r.isRemainder)).toBe(false);
  });

  it("CEIL over-allocation without a remainder-party row → ROUNDING_OVERFLOW", () => {
    const rows = [
      { partyTypeId: "a", ratioBp: 5000 },
      { partyTypeId: "b", ratioBp: 5000 },
    ];
    try {
      splitAmount(n(3), rows, { mode: "CEIL", unit: 1 }, "rem");
      expect.unreachable();
    } catch (e) {
      expect((e as SplitError).code).toBe("ROUNDING_OVERFLOW");
    }
  });

  it("property: every total × every mode sums exactly and never negative", () => {
    for (const mode of ["FLOOR", "ROUND", "CEIL"] as const) {
      // CEIL over-allocates up to (rows − 1) won; from 10원 the remainder party's own 40% row absorbs it
      for (let t = mode === "CEIL" ? 10 : 0; t < 3000; t += 7) {
        const out = splitAmount(n(t), tenant, { mode, unit: 1 }, "rem");
        expect(sum(out)).toBe(n(t));
        for (const r of out) expect(r.amount >= n(0)).toBe(true);
      }
    }
  });

  it("10원 단위 FLOOR: shares are multiples of 10, remainder absorbs the rest", () => {
    const out = splitAmount(n(123457), tenant, { mode: "FLOOR", unit: 10 }, "rem");
    expect(sum(out)).toBe(n(123457));
    for (const r of out.filter((x) => !x.isRemainder)) expect(r.amount % n(10)).toBe(n(0));
  });

  it("carries extra row fields (accounts) through", () => {
    const out = splitAmount(n(100), [{ partyTypeId: "a", ratioBp: 10000, accountId: "acc1" }], FLOOR1, "rem");
    expect(out[0]).toMatchObject({ accountId: "acc1", amount: n(100) });
  });

  it("rejects ratio sums > 10000bp, bad ratios, negative totals", () => {
    expect(() => splitAmount(n(1), [{ partyTypeId: "a", ratioBp: 6000 }, { partyTypeId: "b", ratioBp: 4001 }], FLOOR1, "rem")).toThrow(SplitError);
    expect(() => splitAmount(n(1), [{ partyTypeId: "a", ratioBp: 0.5 }], FLOOR1, "rem")).toThrow(SplitError);
    expect(() => splitAmount(n(-1), [], FLOOR1, "rem")).toThrow(MoneyError);
    expect(() => splitAmount(n(1), [], FLOOR1, "")).toThrow(SplitError);
  });
});
