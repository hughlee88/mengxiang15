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

  it("CEIL over-allocation without a remainder-party row is corrected (no throw)", () => {
    const rows = [
      { partyTypeId: "a", ratioBp: 5000 },
      { partyTypeId: "b", ratioBp: 5000 },
    ];
    // 1.5 + 1.5 → CEIL 2 + 2 = 4 > 3: both rounded up by 0.5 → tie → sort (input order) → "a" gives back 1원
    const out = splitAmount(n(3), rows, { mode: "CEIL", unit: 1 }, "rem");
    expect(out.map((r) => [r.partyTypeId, r.amount])).toEqual([["a", n(1)], ["b", n(2)]]);
  });

  it("over-allocation is taken from the most rounded-up row first; ties by sort, then partyTypeId", () => {
    // total 9: a 1.8→2 (up .2→ floor 1, up 1), b 3.6→4 (floor 3, up 1), c 3.6→4 (floor 3, up 1) = 10 → excess 1
    const rows = [
      { partyTypeId: "c", ratioBp: 4000, sort: 2 },
      { partyTypeId: "b", ratioBp: 4000, sort: 1 },
      { partyTypeId: "a", ratioBp: 2000, sort: 1 },
    ];
    const out = splitAmount(n(9), rows, { mode: "CEIL", unit: 1 }, "rem");
    // all "up" = 1 → lowest sort (1) → partyTypeId "a" < "b" → a is reduced
    expect(Object.fromEntries(out.map((r) => [r.partyTypeId, r.amount]))).toEqual({ c: n(4), b: n(4), a: n(1) });
    // same rows, deterministic regardless of call
    expect(splitAmount(n(9), rows, { mode: "CEIL", unit: 1 }, "rem")).toEqual(out);
  });

  it("FLOOR results are identical to the plain per-row floor + remainder row (0..2000)", () => {
    for (let t = 0; t <= 2000; t++) {
      const out = splitAmount(n(t), tenant, FLOOR1, "rem");
      const expected = tenant.map((r) => (n(t) * n(r.ratioBp)) / n(10000));
      expect(out.filter((r) => !r.isRemainder).map((r) => r.amount)).toEqual(expected);
      const rest = n(t) - expected.reduce((a, b) => a + b, n(0));
      expect(out.find((r) => r.isRemainder)?.amount ?? n(0)).toBe(rest);
      if (rest === n(0)) expect(out.some((r) => r.isRemainder)).toBe(false);
    }
  });

  for (const mode of ["CEIL", "ROUND"] as const) {
    for (const [label, rows, rem] of [
      ["remainder party in rows", tenant, "rem"],
      ["remainder party NOT in rows", tenant, "zzz"],
      ["3-way 1/3 split, remainder not in rows", [{ partyTypeId: "x", ratioBp: 3333 }, { partyTypeId: "y", ratioBp: 3333 }, { partyTypeId: "z", ratioBp: 3334 }], "rem"],
      ["partial ratios (Σ 70%), remainder in rows", [{ partyTypeId: "rem", ratioBp: 3500 }, { partyTypeId: "y", ratioBp: 3500 }], "rem"],
    ] as const) {
      it(`${mode} 0..2000 (${label}): never throws, exact sum, no negative, each row within 1 unit of its exact share`, () => {
        for (let t = 0; t <= 2000; t++) {
          const out = splitAmount(n(t), rows, { mode, unit: 1 }, rem);
          expect(sum(out)).toBe(n(t));
          for (const r of out) {
            expect(r.amount >= n(0)).toBe(true);
            if (!r.isRemainder) {
              const floor = (n(t) * n(r.ratioBp)) / n(10000);
              expect(r.amount >= floor && r.amount <= floor + n(1)).toBe(true);
            }
          }
        }
      });
    }
  }

  it("CEIL / ROUND with 10원 단위 at small totals: exact sum, never negative", () => {
    for (const mode of ["CEIL", "ROUND"] as const) {
      for (let t = 0; t <= 2000; t++) {
        const out = splitAmount(n(t), tenant, { mode, unit: 10 }, "zzz");
        expect(sum(out)).toBe(n(t));
        for (const r of out) expect(r.amount >= n(0)).toBe(true);
      }
    }
  });

  it("property: every total × every mode sums exactly and never negative", () => {
    for (const mode of ["FLOOR", "ROUND", "CEIL"] as const) {
      for (let t = 0; t < 3000; t += 7) {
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
