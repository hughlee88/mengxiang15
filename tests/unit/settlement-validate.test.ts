import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ApiError } from "@/server/errors";
import {
  assertEffectiveFromNotPast,
  checkSaleRulesConfigured,
  computeSupplierRemainder,
  EFFECTIVE_FROM_PAST_TOLERANCE_MS,
  partyTypeMap,
  validateBrackets,
  validateContractOverride,
  validateFeeRuleContent,
  validateProductSplitRows,
  validateSplitRules,
  type FeeRuleContent,
  type PartyTypeInfo,
  type ProductSplitRowInput,
} from "@/server/settlement/validate";
import { contractOverrideSchema, feeRuleCreateSchema, partyTypeCreateSchema, partyTypePatchSchema, productSplitPutSchema } from "@/server/settlement/schemas";

const n = (x: number) => BigInt(x);

const PARTIES: PartyTypeInfo[] = [
  { id: "pt_broker", code: "BROKER", nameKo: "공인중개사", active: true, resolver: "OFFICE" },
  { id: "pt_platform", code: "PLATFORM", nameKo: "플랫폼", active: true, resolver: "PLATFORM" },
  { id: "pt_store", code: "STORE", nameKo: "QR매장", active: true, resolver: "ATTRIBUTED_STORE" },
  { id: "pt_interpreter", code: "INTERPRETER", nameKo: "통역원", active: true, resolver: "ASSIGNED_INTERPRETER" },
  { id: "pt_supplier", code: "SUPPLIER", nameKo: "판매자·여행사·광고주", active: true, resolver: "PRODUCT_SUPPLIER" },
  { id: "pt_referrer", code: "REFERRER", nameKo: "추천인", active: true, resolver: "MANUAL" },
  { id: "pt_old", code: "OLD", nameKo: "폐지된 유형", active: false, resolver: "MANUAL" },
];
const P = partyTypeMap(PARTIES);

const V1: FeeRuleContent = {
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
  rounding: { mode: "FLOOR", unit: 1 },
  remainderPartyTypeId: "pt_platform",
};

function code(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    if (e instanceof ApiError) return e.code;
    throw e;
  }
}

function details(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return (e as ApiError).details;
  }
  return undefined;
}

describe("fee rule version validation", () => {
  it("initial version (HANDOFF 3.6) is valid; SALE empty → warning, not error", () => {
    const r = validateFeeRuleContent(V1, P);
    expect(r.warnings).toEqual(["SALE_RULES_MISSING"]);
  });

  it("non-empty group must sum to exactly 10000bp → SPLIT_SUM_INVALID with group details", () => {
    const bad = { ...V1, splits: V1.splits.map((s) => (s.partyTypeId === "pt_interpreter" ? { ...s, ratioBp: 1399 } : s)) };
    expect(code(() => validateFeeRuleContent(bad, P))).toBe("SPLIT_SUM_INVALID");
    expect(details(() => validateFeeRuleContent(bad, P))).toEqual({ groups: [{ dealKind: "LEASE", payerSide: "TENANT", sumBp: 9999, expectedBp: 10000 }] });
  });

  it("SALE rules: sides must match the deal kind; partial SALE config still warns", () => {
    const withSale = { ...V1, splits: [...V1.splits, { dealKind: "SALE" as const, payerSide: "BUYER" as const, partyTypeId: "pt_broker", ratioBp: 10000 }] };
    expect(validateFeeRuleContent(withSale, P).warnings).toEqual(["SALE_RULES_MISSING"]);
    expect(checkSaleRulesConfigured(withSale)).toEqual({ configured: false, missingSides: ["SELLER"] });
    const both = { ...withSale, splits: [...withSale.splits, { dealKind: "SALE" as const, payerSide: "SELLER" as const, partyTypeId: "pt_platform", ratioBp: 10000 }] };
    expect(validateFeeRuleContent(both, P).warnings).toEqual([]);
    expect(checkSaleRulesConfigured(both).configured).toBe(true);
    const wrongSide = { ...V1, splits: [...V1.splits, { dealKind: "SALE" as const, payerSide: "TENANT" as const, partyTypeId: "pt_broker", ratioBp: 10000 }] };
    expect(code(() => validateFeeRuleContent(wrongSide, P))).toBe("SPLIT_SIDE_INVALID");
  });

  it("checkSaleRulesConfigured accepts DB-shaped versions (splitRules)", () => {
    expect(checkSaleRulesConfigured({ splitRules: [] })).toEqual({ configured: false, missingSides: ["BUYER", "SELLER"] });
  });

  it("duplicate party in a group, unknown / inactive / supplier party types", () => {
    const dup = { ...V1, splits: [...V1.splits.slice(0, 4), { dealKind: "LEASE" as const, payerSide: "TENANT" as const, partyTypeId: "pt_broker", ratioBp: 0 }, ...V1.splits.slice(4)] };
    expect(code(() => validateFeeRuleContent(dup, P))).toBe("SPLIT_DUPLICATE_PARTY");
    expect(code(() => validateFeeRuleContent({ ...V1, remainderPartyTypeId: "nope" }, P))).toBe("PARTY_TYPE_UNKNOWN");
    expect(code(() => validateFeeRuleContent({ ...V1, remainderPartyTypeId: "pt_old" }, P))).toBe("PARTY_TYPE_INACTIVE");
    const supplier = V1.splits.map((s) => (s.partyTypeId === "pt_interpreter" ? { ...s, partyTypeId: "pt_supplier" } : s));
    expect(code(() => validateSplitRules(supplier, P))).toBe("SPLIT_PARTY_NOT_ALLOWED");
  });

  it("a new party type (added by the operator) can take a share — no code change", () => {
    const splits = V1.splits.map((s) => (s.partyTypeId === "pt_interpreter" ? { ...s, ratioBp: 1000 } : s));
    splits.push({ dealKind: "LEASE", payerSide: "TENANT", partyTypeId: "pt_referrer", ratioBp: 400 });
    expect(validateFeeRuleContent({ ...V1, splits }, P).warnings).toEqual(["SALE_RULES_MISSING"]);
  });

  it("brackets: max > min, no overlap per (class, deal)", () => {
    const b = V1.brackets[0]!;
    expect(code(() => validateBrackets([{ ...b, maxAmount: b.minAmount }]))).toBe("BRACKET_INVALID");
    expect(code(() => validateBrackets([b, { ...b, minAmount: n(90_000_000), maxAmount: null }]))).toBe("BRACKET_OVERLAP");
    expect(code(() => validateBrackets([b, { ...b, minAmount: n(100_000_000), maxAmount: null }]))).toBeNull();
    expect(code(() => validateBrackets([{ ...b, maxAmount: null }, { ...b, minAmount: n(100_000_000), maxAmount: null }]))).toBe("BRACKET_OVERLAP");
    expect(code(() => validateBrackets([b, { ...b, dealKind: "SALE" }]))).toBeNull();
  });

  it("QR store incentive rules are gone (2026-12-01): no incentive block, no INCENTIVE_* warning", () => {
    expect(V1).not.toHaveProperty("incentive");
    expect(validateFeeRuleContent(V1, P).warnings).toEqual(["SALE_RULES_MISSING"]);
  });
});

describe("POST /api/admin/fee-rules body schema", () => {
  const body = {
    reason: "v2",
    brackets: [{ propertyClass: "HOUSING", dealKind: "LEASE", minAmount: 50000000, maxAmount: "100000000", rateBp: 40, capAmount: 300000 }],
    rentFormula: { monthlyMultiplier: 100, fallbackMultiplier: 70, fallbackThreshold: 50000000 },
    splits: [{ dealKind: "LEASE", payerSide: "TENANT", partyTypeId: "pt_broker", ratioBp: 10000 }],
    rounding: { mode: "FLOOR", unit: 1 },
    remainderPartyTypeId: "pt_platform",
  };
  it("parses money to bigint", () => {
    const r = feeRuleCreateSchema.parse(body);
    expect(r.brackets[0]!.maxAmount).toBe(n(100_000_000));
    expect(r.rentFormula.fallbackThreshold).toBe(n(50_000_000));
    expect(r.brackets[0]!.note).toBeNull();
  });
  it("rejects floats, ratios > 10000bp, unknown keys, missing reason, bad rounding", () => {
    expect(() => feeRuleCreateSchema.parse({ ...body, rentFormula: { ...body.rentFormula, fallbackThreshold: 10000.5 } })).toThrow();
    // removed 2026-12-01: an `incentive` block (consult advance / minimum guarantee) is now an unknown key
    expect(() => feeRuleCreateSchema.parse({ ...body, incentive: { consultAmount: 10000, minGuaranteeAmount: 10000, payConsultOnlyCases: true, partyTypeId: "pt_store" } })).toThrow();
    expect(() => feeRuleCreateSchema.parse({ ...body, splits: [{ ...body.splits[0], ratioBp: 10001 }] })).toThrow();
    expect(() => feeRuleCreateSchema.parse({ ...body, splits: [{ ...body.splits[0], ratioBp: 40.5 }] })).toThrow();
    expect(() => feeRuleCreateSchema.parse({ ...body, extra: 1 })).toThrow();
    expect(() => feeRuleCreateSchema.parse({ ...body, reason: " " })).toThrow();
    expect(() => feeRuleCreateSchema.parse({ ...body, rounding: { mode: "BANKERS", unit: 1 } })).toThrow();
    expect(() => feeRuleCreateSchema.parse({ ...body, rounding: { mode: "FLOOR", unit: 0 } })).toThrow();
  });
});

describe("party type schemas", () => {
  it("code is UPPER_SNAKE, resolver from the enum; code/resolver cannot be patched", () => {
    expect(partyTypeCreateSchema.parse({ code: "REFERRER", nameKo: "추천인", resolver: "MANUAL" }).code).toBe("REFERRER");
    expect(() => partyTypeCreateSchema.parse({ code: "referrer", nameKo: "추천인", resolver: "MANUAL" })).toThrow();
    expect(() => partyTypeCreateSchema.parse({ code: "X", nameKo: "x", resolver: "SOMETHING" })).toThrow();
    expect(() => partyTypePatchSchema.parse({ code: "NEW" })).toThrow();
    expect(() => partyTypePatchSchema.parse({ resolver: "MANUAL" })).toThrow();
    expect(() => partyTypePatchSchema.parse({})).toThrow();
    expect(partyTypePatchSchema.parse({ active: false })).toEqual({ active: false });
  });
});

describe("commerce split rows (products / templates)", () => {
  const pct = (partyTypeId: string, valueBp: number, extra: Partial<ProductSplitRowInput> = {}): ProductSplitRowInput => ({ partyTypeId, accountKind: null, accountId: null, mode: "PCT", valueBp, amountWon: null, ...extra });
  const fixed = (partyTypeId: string, won: number, extra: Partial<ProductSplitRowInput> = {}): ProductSplitRowInput => ({ partyTypeId, accountKind: null, accountId: null, mode: "FIXED", valueBp: null, amountWon: n(won), ...extra });

  it("initial template (platform 10% + store 0%): supplier gets the remainder", () => {
    const r = validateProductSplitRows([pct("pt_platform", 1000), pct("pt_store", 0)], P, n(120_000));
    expect(r.supplierRemainder).toEqual({ pctBp: 9000, fixedTotal: n(0), amountAtPrice: n(108_000), exceedsPrice: false });
  });

  it("Σ% > 100% → FEE_SPLIT_EXCEEDS", () => {
    expect(code(() => validateProductSplitRows([pct("pt_platform", 6000), pct("pt_store", 4001)], P, null))).toBe("FEE_SPLIT_EXCEEDS");
  });

  it("% applied to price + fixed > price → FEE_SPLIT_EXCEEDS; = price is allowed", () => {
    expect(code(() => validateProductSplitRows([pct("pt_platform", 5000), fixed("pt_referrer", 50_001, { accountKind: "USER", accountId: "u1" })], P, n(100_000)))).toBe("FEE_SPLIT_EXCEEDS");
    const ok = validateProductSplitRows([pct("pt_platform", 5000), fixed("pt_referrer", 50_000, { accountKind: "USER", accountId: "u1" })], P, n(100_000));
    expect(ok.supplierRemainder.amountAtPrice).toBe(n(0));
    expect(code(() => validateProductSplitRows([fixed("pt_platform", 100_001)], P, n(100_000)))).toBe("FEE_SPLIT_EXCEEDS");
    // no price (ads / templates): fixed amounts are not compared
    expect(validateProductSplitRows([fixed("pt_platform", 300_000)], P, null).supplierRemainder).toEqual({ pctBp: 10000, fixedTotal: n(300_000), amountAtPrice: null, exceedsPrice: false });
  });

  it("supplier is never a row; account rules per resolver", () => {
    expect(code(() => validateProductSplitRows([pct("pt_supplier", 9000)], P, null))).toBe("SUPPLIER_ROW_NOT_ALLOWED");
    expect(code(() => validateProductSplitRows([pct("pt_platform", 1000, { accountKind: "USER", accountId: "x" })], P, null))).toBe("ACCOUNT_NOT_ALLOWED");
    expect(code(() => validateProductSplitRows([pct("pt_referrer", 100)], P, null))).toBe("ACCOUNT_REQUIRED");
    expect(code(() => validateProductSplitRows([pct("pt_store", 100, { accountKind: "USER", accountId: "s1" })], P, null))).toBe("ACCOUNT_KIND_MISMATCH");
    const r = validateProductSplitRows([pct("pt_store", 100, { accountId: "s1" })], P, null);
    expect(r.rows[0]).toMatchObject({ accountKind: "STORE", accountId: "s1" }); // derived from the resolver
    expect(code(() => validateProductSplitRows([pct("pt_store", 100), pct("pt_store", 100)], P, null))).toBe("DUPLICATE_PARTY_ROW");
    expect(code(() => validateProductSplitRows([pct("pt_old", 100, { accountKind: "USER", accountId: "u" })], P, null))).toBe("PARTY_TYPE_INACTIVE");
  });

  it("PUT body: PCT needs valueBp, FIXED needs amountWon (won integer)", () => {
    const r = productSplitPutSchema.parse({ reason: "r", rows: [{ partyTypeId: "pt_platform", mode: "PCT", valueBp: 1000 }, { partyTypeId: "pt_referrer", mode: "FIXED", amountWon: "5000", accountKind: "USER", accountId: "u1" }] });
    expect(r.rows[1]).toEqual({ partyTypeId: "pt_referrer", accountKind: "USER", accountId: "u1", mode: "FIXED", valueBp: null, amountWon: n(5000) });
    expect(() => productSplitPutSchema.parse({ reason: "r", rows: [{ partyTypeId: "p", mode: "PCT", amountWon: 1 }] })).toThrow();
    expect(() => productSplitPutSchema.parse({ reason: "r", rows: [{ partyTypeId: "p", mode: "FIXED", amountWon: 1.5 }] })).toThrow();
    expect(() => productSplitPutSchema.parse({ rows: [] })).toThrow(); // reason required
  });
});

describe("computeSupplierRemainder (read path, never throws)", () => {
  const fixed = (won: number) => ({ mode: "FIXED" as const, valueBp: null, amountWon: n(won) });
  const pct = (bp: number) => ({ mode: "PCT" as const, valueBp: bp, amountWon: null });
  it("fits → same numbers as validateProductSplitRows, exceedsPrice false", () => {
    expect(computeSupplierRemainder([pct(1000), fixed(5000)], n(120_000))).toEqual({ pctBp: 9000, fixedTotal: n(5000), amountAtPrice: n(103_000), exceedsPrice: false });
    expect(computeSupplierRemainder([fixed(120_000)], n(120_000))).toMatchObject({ amountAtPrice: n(0), exceedsPrice: false });
  });
  it("price lowered below FIXED → flagged, supplier amount clamped to 0 (no throw)", () => {
    expect(computeSupplierRemainder([fixed(5000)], n(4000))).toEqual({ pctBp: 10000, fixedTotal: n(5000), amountAtPrice: n(0), exceedsPrice: true });
    expect(computeSupplierRemainder([pct(5000), fixed(2001)], n(4000))).toMatchObject({ amountAtPrice: n(0), exceedsPrice: true });
    expect(computeSupplierRemainder([pct(5000), fixed(2000)], n(4000))).toMatchObject({ amountAtPrice: n(0), exceedsPrice: false });
  });
  it("no price (templates / ads) → never flagged", () => {
    expect(computeSupplierRemainder([fixed(10_000_000)], null)).toMatchObject({ amountAtPrice: null, exceedsPrice: false });
  });
});

describe("effectiveFrom guard (no retroactive versions)", () => {
  const now = new Date("2026-12-01T12:00:00Z");
  it("now, future and within the tolerance are accepted; undefined = now", () => {
    expect(code(() => assertEffectiveFromNotPast(undefined, now))).toBeNull();
    expect(code(() => assertEffectiveFromNotPast(now, now))).toBeNull();
    expect(code(() => assertEffectiveFromNotPast(new Date("2027-01-01T00:00:00Z"), now))).toBeNull();
    expect(code(() => assertEffectiveFromNotPast(new Date(now.getTime() - EFFECTIVE_FROM_PAST_TOLERANCE_MS), now))).toBeNull();
  });
  it("earlier than now − tolerance → 400 EFFECTIVE_FROM_IN_PAST", () => {
    expect(code(() => assertEffectiveFromNotPast(new Date(now.getTime() - EFFECTIVE_FROM_PAST_TOLERANCE_MS - 1), now))).toBe("EFFECTIVE_FROM_IN_PAST");
    expect(code(() => assertEffectiveFromNotPast(new Date("2026-06-01T00:00:00Z"), now))).toBe("EFFECTIVE_FROM_IN_PAST");
    expect(code(() => assertEffectiveFromNotPast(new Date("invalid"), now))).toBe("EFFECTIVE_FROM_IN_PAST");
  });
});

describe("contract override", () => {
  it("rows use the contract's deal kind sides and sum to 10000bp per side", () => {
    const o = contractOverrideSchema.parse({ splits: [{ payerSide: "BUYER", partyTypeId: "pt_broker", ratioBp: 7000 }, { payerSide: "BUYER", partyTypeId: "pt_platform", ratioBp: 3000 }], feeAmounts: { BUYER: 2000000 } });
    expect(o.feeAmounts.BUYER).toBe(n(2_000_000));
    expect(code(() => validateContractOverride(o, "SALE", P))).toBeNull();
    expect(code(() => validateContractOverride(o, "LEASE", P))).toBe("SPLIT_SIDE_INVALID");
    const bad = contractOverrideSchema.parse({ splits: [{ payerSide: "BUYER", partyTypeId: "pt_broker", ratioBp: 7000 }] });
    expect(code(() => validateContractOverride(bad, "SALE", P))).toBe("SPLIT_SUM_INVALID");
    const badFee = contractOverrideSchema.parse({ splits: [], feeAmounts: { TENANT: 1 } });
    expect(code(() => validateContractOverride(badFee, "SALE", P))).toBe("SPLIT_SIDE_INVALID");
  });

  it("payee accounts follow the party type's resolver (auditor finding I)", () => {
    const rows = (over: Record<string, Record<string, unknown>> = {}, extra: Record<string, unknown>[] = []) =>
      contractOverrideSchema.parse({ splits: [
        { payerSide: "TENANT", partyTypeId: "pt_broker", ratioBp: 4000, ...over.broker }, { payerSide: "TENANT", partyTypeId: "pt_platform", ratioBp: extra.length ? 3000 : 4000, ...over.platform },
        { payerSide: "TENANT", partyTypeId: "pt_store", ratioBp: 600, ...over.store }, { payerSide: "TENANT", partyTypeId: "pt_interpreter", ratioBp: 1400, ...over.interp }, ...extra,
      ] });
    const v = (o: ReturnType<typeof rows>) => code(() => validateContractOverride(o, "LEASE", P));
    expect(v(rows({ platform: { accountKind: "STORE", accountId: "s1" } }))).toBe("ACCOUNT_NOT_ALLOWED");
    expect(v(rows({ platform: { accountId: "s1" } }))).toBe("ACCOUNT_NOT_ALLOWED");
    expect(v(rows({ store: { accountKind: "USER", accountId: "u1" } }))).toBe("ACCOUNT_KIND_MISMATCH");
    expect(v(rows({ interp: { accountKind: "STORE", accountId: "s1" } }))).toBe("ACCOUNT_KIND_MISMATCH");
    expect(v(rows({}, [{ payerSide: "TENANT", partyTypeId: "pt_referrer", ratioBp: 1000 }]))).toBe("ACCOUNT_REQUIRED");
    expect(v(rows({}, [{ payerSide: "TENANT", partyTypeId: "pt_referrer", ratioBp: 1000, accountId: "u1" }]))).toBe("ACCOUNT_REQUIRED");
    expect(v(rows({}, [{ payerSide: "TENANT", partyTypeId: "pt_supplier", ratioBp: 1000 }]))).toBe("SPLIT_PARTY_NOT_ALLOWED");
    // normalization: bare id gets the resolver's kind; a kind without id is dropped (payee from the frozen snapshot)
    const ok = validateContractOverride(rows({ store: { accountId: "s2" }, interp: { accountKind: "USER" } }, [{ payerSide: "TENANT", partyTypeId: "pt_referrer", ratioBp: 1000, accountKind: "AGENCY", accountId: "a1" }]), "LEASE", P);
    expect(ok.splits.map((s) => [s.partyTypeId, s.accountKind, s.accountId])).toEqual([
      ["pt_broker", null, null], ["pt_platform", null, null], ["pt_store", "STORE", "s2"], ["pt_interpreter", null, null], ["pt_referrer", "AGENCY", "a1"],
    ]);
  });

  it("fee rule content: unresolvedShareTo is optional and limited to REMAINDER_PARTY | HOLD", () => {
    const base = { ...V1, splits: V1.splits, reason: "x" };
    const j = JSON.parse(JSON.stringify(base, (_k, x) => (typeof x === "bigint" ? x.toString() : x)));
    expect(feeRuleCreateSchema.safeParse(j).success).toBe(true);
    expect(feeRuleCreateSchema.safeParse({ ...j, unresolvedShareTo: "HOLD" }).success).toBe(true);
    expect(feeRuleCreateSchema.safeParse({ ...j, unresolvedShareTo: "PLATFORM" }).success).toBe(false);
  });
});

describe("migration seed data (revenue_split_flexible) satisfies the validators", () => {
  const sql = readFileSync(path.resolve(__dirname, "../../prisma/migrations/20261201090000_revenue_split_flexible/migration.sql"), "utf8");
  it("fee rule v1 split groups each sum to 10000bp, SALE empty", () => {
    const rows = [...sql.matchAll(/\('fsr_[^']+',\s*'frv_1',\s*'(\w+)',\s*'(\w+)',\s*'(\w+)',\s*(\d+),/g)].map((m) => ({ dealKind: m[1] as "LEASE", payerSide: m[2] as "TENANT", partyTypeId: m[3]!, ratioBp: Number(m[4]) }));
    expect(rows.length).toBe(6);
    expect(() => validateSplitRules(rows, P)).not.toThrow();
    expect(checkSaleRulesConfigured({ splits: rows }).configured).toBe(false);
  });
  it("templates: SHOP & TRAVEL = platform 1000bp + store 0bp, AD empty", () => {
    const rows = [...sql.matchAll(/\('fstr_[^']+',\s*'(fst_\w+)',\s*'(\w+)',\s*'PCT',\s*(\d+),/g)].map((m) => ({ tpl: m[1], party: m[2], bp: Number(m[3]) }));
    expect(rows).toEqual([
      { tpl: "fst_shop_1", party: "pt_platform", bp: 1000 },
      { tpl: "fst_shop_1", party: "pt_store", bp: 0 },
      { tpl: "fst_travel_1", party: "pt_platform", bp: 1000 },
      { tpl: "fst_travel_1", party: "pt_store", bp: 0 },
    ]);
  });
});

describe("migration contract_override_history_append_only (audit F2)", () => {
  const sql = readFileSync(path.resolve(__dirname, "../../prisma/migrations/20261201150000_contract_override_history_append_only/migration.sql"), "utf8");
  it("forbids UPDATE and DELETE on contract_override_history via trigger", () => {
    expect(sql).toMatch(/CREATE TRIGGER "contract_override_history_append_only" BEFORE UPDATE OR DELETE ON "contract_override_history" FOR EACH ROW EXECUTE FUNCTION "m15_reject_history_mutation"\(\)/);
    expect(sql).toMatch(/RAISE EXCEPTION 'IMMUTABLE_HISTORY:/);
  });
  it("the applied revenue_split_flexible migration is not edited for this (new migration only)", () => {
    const base = readFileSync(path.resolve(__dirname, "../../prisma/migrations/20261201090000_revenue_split_flexible/migration.sql"), "utf8");
    expect(base).not.toContain("contract_override_history_append_only");
  });
});
