/**
 * Settlement audit (2026-12-01 revision): QR store share = its split-rule row only (no consult advance / minimum
 * guarantee). Pure: uses the generic splitter with rule DATA (HANDOFF 3.6 initial values written here as test
 * fixtures, not read from code). The brokerage-fee step (환산식 + 요율표) is W4 — there is no engine function yet, so
 * `feeFromRule` below is the HANDOFF formula written in the test to check the worked example end to end.
 */
import { describe, expect, it } from "vitest";
import { splitAmount } from "@/server/settlement/split";
import { feeRuleCreateSchema } from "@/server/settlement/schemas";

const B = (x: number) => BigInt(x);
type Bracket = { minAmount: bigint; maxAmount: bigint | null; rateBp: number; capAmount: bigint | null };
type Rule = { rentFormula: { monthlyMultiplier: number; fallbackMultiplier: number; fallbackThreshold: bigint }; brackets: Bracket[] };

/** HANDOFF 3.6 A-1: 환산 = 보증금 + 월세 × 100, 그 값이 5천만 원 미만이면 보증금 + 월세 × 70 (계수·기준은 규칙 데이터) */
function convertedAmount(r: Rule, deposit: bigint, monthly: bigint) {
  const a = deposit + monthly * B(r.rentFormula.monthlyMultiplier);
  return a < r.rentFormula.fallbackThreshold ? deposit + monthly * B(r.rentFormula.fallbackMultiplier) : a;
}
function feeFromRule(r: Rule, amount: bigint): bigint | null {
  const b = r.brackets.find((x) => amount >= x.minAmount && (x.maxAmount === null || amount < x.maxAmount));
  if (!b) return null;
  const f = (amount * B(b.rateBp)) / B(10000);
  return b.capAmount !== null && f > b.capAmount ? b.capAmount : f;
}

// fixtures = HANDOFF 3.6 initial values (seed v1); ids are opaque — the splitter must not care what they mean
const V1: Rule = {
  rentFormula: { monthlyMultiplier: 100, fallbackMultiplier: 70, fallbackThreshold: B(50_000_000) },
  brackets: [{ minAmount: B(50_000_000), maxAmount: B(100_000_000), rateBp: 40, capAmount: B(300_000) }],
};
const TENANT = [
  { partyTypeId: "p_a", ratioBp: 4000 },
  { partyTypeId: "p_b", ratioBp: 4000 },
  { partyTypeId: "p_store", ratioBp: 600 },
  { partyTypeId: "p_d", ratioBp: 1400 },
];
const LANDLORD = [
  { partyTypeId: "p_a", ratioBp: 6000 },
  { partyTypeId: "p_b", ratioBp: 4000 },
];
const FLOOR1 = { mode: "FLOOR" as const, unit: 1 };
const amt = (rows: ReturnType<typeof splitAmount>, id: string) => rows.filter((r) => r.partyTypeId === id).reduce((a, r) => a + r.amount, B(0));
const sum = (rows: ReturnType<typeof splitAmount>) => rows.reduce((a, r) => a + r.amount, B(0));

describe("QR store share — worked examples (HANDOFF 2.3 / 4장 1번, 2026-12-01)", () => {
  it("deposit 10,000,000 + monthly 650,000 → 환산 75,000,000 → fee 300,000 → store 18,000 (no deduction, no guarantee)", () => {
    const conv = convertedAmount(V1, B(10_000_000), B(650_000));
    expect(conv).toBe(B(75_000_000));
    const fee = feeFromRule(V1, conv);
    expect(fee).toBe(B(300_000));
    const rows = splitAmount(fee!, TENANT, FLOOR1, "p_b");
    expect(amt(rows, "p_a")).toBe(B(120_000));
    expect(amt(rows, "p_b")).toBe(B(120_000));
    expect(amt(rows, "p_store")).toBe(B(18_000));
    expect(amt(rows, "p_d")).toBe(B(42_000));
    expect(sum(rows)).toBe(B(300_000));
    expect(rows.some((r) => r.isRemainder)).toBe(false);
  });

  it("small fee 100,000 → store 6,000 paid as is (no minimum 10,000 top-up)", () => {
    const rows = splitAmount(B(100_000), TENANT, FLOOR1, "p_b");
    expect(amt(rows, "p_store")).toBe(B(6_000));
    expect(sum(rows)).toBe(B(100_000));
    // even a tiny fee: share is exactly ratio × fee, floored
    expect(amt(splitAmount(B(10_000), TENANT, FLOOR1, "p_b"), "p_store")).toBe(B(600));
    expect(amt(splitAmount(B(0), TENANT, FLOOR1, "p_b"), "p_store")).toBe(B(0));
  });

  it("landlord side has no store row → store gets 0 there; 중개사 60 / 플랫폼 40", () => {
    const rows = splitAmount(B(300_000), LANDLORD, FLOOR1, "p_b");
    expect(amt(rows, "p_store")).toBe(B(0));
    expect(amt(rows, "p_a")).toBe(B(180_000));
    expect(amt(rows, "p_b")).toBe(B(120_000));
  });

  it("끝수 절사 + 나머지 → remainder party (100,005원)", () => {
    const rows = splitAmount(B(100_005), TENANT, FLOOR1, "p_b");
    expect(amt(rows, "p_store")).toBe(B(6_000)); // 6,000.3 → 6,000
    expect(amt(rows, "p_d")).toBe(B(14_000)); // 14,000.7 → 14,000
    expect(rows.find((r) => r.isRemainder)).toMatchObject({ partyTypeId: "p_b", amount: B(1) });
    expect(sum(rows)).toBe(B(100_005));
    // 십원 단위 절사 when the rule says so
    const r10 = splitAmount(B(100_005), TENANT, { mode: "FLOOR", unit: 10 }, "p_b");
    expect(amt(r10, "p_store")).toBe(B(6_000));
    expect(sum(r10)).toBe(B(100_005));
  });

  it("changing the DATA changes the result: store 6% → 8%, new party type added, cap/bracket changed", () => {
    const changed = [
      { partyTypeId: "p_a", ratioBp: 4000 },
      { partyTypeId: "p_b", ratioBp: 3500 },
      { partyTypeId: "p_store", ratioBp: 800 },
      { partyTypeId: "p_d", ratioBp: 1200 },
      { partyTypeId: "p_new_referrer", ratioBp: 500 },
    ];
    const rows = splitAmount(B(300_000), changed, FLOOR1, "p_b");
    expect(amt(rows, "p_store")).toBe(B(24_000));
    expect(amt(rows, "p_new_referrer")).toBe(B(15_000));
    expect(sum(rows)).toBe(B(300_000));
    const v2: Rule = { ...V1, brackets: [{ ...V1.brackets[0], capAmount: B(250_000) }] };
    expect(feeFromRule(v2, B(75_000_000))).toBe(B(250_000));
  });

  it("환산식: below 5천만 → × 70; seed v1 has NO bracket below 5천만 (W4 pending: 조례 요율표)", () => {
    const conv = convertedAmount(V1, B(5_000_000), B(400_000)); // 45,000,000 < 50,000,000 → 5,000,000 + 28,000,000
    expect(conv).toBe(B(33_000_000));
    expect(feeFromRule(V1, conv)).toBeNull();
    // boundary: exactly 50,000,000 stays × 100
    expect(convertedAmount(V1, B(0), B(500_000))).toBe(B(50_000_000));
  });

  it("fee rule body: no incentive / consult / guarantee fields accepted any more", () => {
    const base = {
      reason: "x", brackets: [], rentFormula: { monthlyMultiplier: 100, fallbackMultiplier: 70, fallbackThreshold: 50_000_000 },
      splits: [], rounding: { mode: "FLOOR", unit: 1 }, remainderPartyTypeId: "pt_platform",
    };
    expect(() => feeRuleCreateSchema.parse(base)).not.toThrow();
    expect(() => feeRuleCreateSchema.parse({ ...base, consultAmount: 10000 })).toThrow();
    expect(() => feeRuleCreateSchema.parse({ ...base, minGuaranteeAmount: 10000 })).toThrow();
  });
});
