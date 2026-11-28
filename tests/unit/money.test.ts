import { describe, expect, it } from "vitest";
import { applyBp, applyPerMille, formatWon, moneyFromApi, moneyToApi, mulDivFloor, MoneyError } from "@/lib/money";

describe("money", () => {
  it("BigInt → number at API boundary", () => {
    expect(moneyToApi(BigInt(850000))).toBe(850000);
    expect(moneyToApi(null)).toBeNull();
    expect(moneyToApi(BigInt(Number.MAX_SAFE_INTEGER))).toBe(Number.MAX_SAFE_INTEGER);
    expect(() => moneyToApi(BigInt(Number.MAX_SAFE_INTEGER) + BigInt(1))).toThrow(MoneyError);
  });

  it("parses integer numbers and digit strings only", () => {
    expect(moneyFromApi(1000000)).toBe(BigInt(1000000));
    expect(moneyFromApi("1500000")).toBe(BigInt(1500000));
    expect(moneyFromApi(" 42 ")).toBe(BigInt(42));
    expect(moneyFromApi("")).toBeNull();
    expect(moneyFromApi(null)).toBeNull();
    expect(moneyFromApi(undefined)).toBeNull();
    // 매매가 > Int32
    expect(moneyFromApi(3_500_000_000)).toBe(BigInt(3_500_000_000));
  });

  it("rejects floats, separators, exponents, negatives, unsafe", () => {
    for (const bad of [1.5, NaN, Infinity, "1,000", "1e6", "₩1000", "10.0", {}, true, Number.MAX_SAFE_INTEGER + 2, "99999999999999999"]) {
      expect(() => moneyFromApi(bad)).toThrow(MoneyError);
    }
    expect(() => moneyFromApi(-1)).toThrow(MoneyError);
    expect(moneyFromApi(-1, { allowNegative: true })).toBe(BigInt(-1));
  });

  it("integer ratio math floors without floats", () => {
    // 0.4% of 75,000,000 = 300,000
    expect(applyBp(BigInt(75_000_000), 40)).toBe(BigInt(300_000));
    // tenant split store 60‰ of 300,000 = 18,000
    expect(applyPerMille(BigInt(300_000), 60)).toBe(BigInt(18_000));
    expect(applyPerMille(BigInt(999), 60)).toBe(BigInt(59)); // 59.94 floored
    expect(mulDivFloor(BigInt(-7), BigInt(1), BigInt(2))).toBe(BigInt(-4));
    expect(() => applyBp(BigInt(1), 0.5)).toThrow(MoneyError);
  });

  it("formats won", () => {
    expect(formatWon(BigInt(1234567))).toBe("₩1,234,567");
    expect(formatWon(0)).toBe("₩0");
    expect(formatWon(null)).toBe("");
  });
});
