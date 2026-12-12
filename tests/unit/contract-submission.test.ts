import { describe, expect, it } from "vitest";
import { ApiError } from "@/server/errors";
import { assertAdFee, rejectSchema, submissionAdminPatchSchema, submissionCreateSchema, submissionPatchSchema, toDate, validateSubmissionValues, type SubmissionValues } from "@/server/contracts/validate";

const n = (x: number) => BigInt(x);
const code = (fn: () => unknown) => {
  try {
    fn();
    return null;
  } catch (e) {
    if (e instanceof ApiError) return e.code;
    throw e;
  }
};
const LEASE: SubmissionValues = {
  dealKind: "LEASE", contractDate: toDate("2026-12-10"), deposit: n(1_000_000), monthlyRent: n(850_000), salePrice: null,
  leaseStart: toDate("2026-12-15"), leaseEnd: toDate("2027-03-15"), paymentCompletedAt: null, documentRawAssetId: null, note: "",
  annualRent: null, officetelQualified: null, agreedRateBp: {}, feeCollectedFrom: "BOTH", brokerVatIncluded: false, adFeeAmount: n(300_000),
};

describe("contract submission body", () => {
  it("광고료 (2026-12-12): whole won > 0, required on submit; null clears it in a patch", () => {
    expect(submissionCreateSchema.parse({ dealKind: "LEASE", contractDate: "2026-12-10", adFeeAmount: "300000" }).adFeeAmount).toBe(n(300_000));
    expect(() => submissionCreateSchema.parse({ dealKind: "LEASE", contractDate: "2026-12-10", adFeeAmount: 1.5 })).toThrow();
    expect(() => submissionCreateSchema.parse({ dealKind: "LEASE", contractDate: "2026-12-10", adFeeAmount: -1 })).toThrow();
    expect(code(() => assertAdFee({ adFeeAmount: n(1) }))).toBeNull();
    expect(code(() => assertAdFee({ adFeeAmount: null }))).toBe("CONTRACT_FIELDS_REQUIRED");
    expect(code(() => assertAdFee({ adFeeAmount: n(0) }))).toBe("AD_FEE_INVALID");
  });
  it("money → bigint, dates YYYY-MM-DD, unknown keys rejected", () => {
    const b = submissionCreateSchema.parse({ dealKind: "LEASE", contractDate: "2026-12-10", deposit: "1000000", monthlyRent: 850000, leaseStart: "2026-12-15", leaseEnd: "2027-03-15" });
    expect(b.deposit).toBe(n(1_000_000));
    expect(b.monthlyRent).toBe(n(850_000));
    expect(() => submissionCreateSchema.parse({ dealKind: "LEASE", contractDate: "2026-12-10", deposit: 1000000.5 })).toThrow();
    expect(() => submissionCreateSchema.parse({ dealKind: "LEASE", contractDate: "2026-02-30" })).toThrow();
    expect(() => submissionCreateSchema.parse({ dealKind: "LEASE", contractDate: "2026-12-10", status: "CONFIRMED" })).toThrow();
    expect(() => submissionCreateSchema.parse({ dealKind: "LEASE", contractDate: "2026-12-10", deposit: -1 })).toThrow();
    expect(() => submissionPatchSchema.parse({})).toThrow();
    expect(() => rejectSchema.parse({ reason: "  " })).toThrow();
    expect(() => submissionAdminPatchSchema.parse({ paymentCompletedAt: "2026-12-20T10:00:00+09:00" })).toThrow(); // reason required
  });
  it("LEASE needs deposit + period (전세: monthlyRent may be empty); SALE needs a sale price", () => {
    expect(code(() => validateSubmissionValues(LEASE))).toBeNull();
    expect(code(() => validateSubmissionValues({ ...LEASE, monthlyRent: null }))).toBeNull();
    expect(code(() => validateSubmissionValues({ ...LEASE, deposit: null }))).toBe("CONTRACT_FIELDS_REQUIRED");
    expect(code(() => validateSubmissionValues({ ...LEASE, leaseEnd: null }))).toBe("CONTRACT_FIELDS_REQUIRED");
    expect(code(() => validateSubmissionValues({ ...LEASE, leaseEnd: toDate("2026-12-15") }))).toBe("LEASE_PERIOD_INVALID");
    expect(code(() => validateSubmissionValues({ ...LEASE, salePrice: n(1) }))).toBe("SALE_PRICE_NOT_ALLOWED");
    const sale = { ...LEASE, dealKind: "SALE" as const, monthlyRent: null, deposit: null, leaseStart: null, leaseEnd: null };
    expect(code(() => validateSubmissionValues(sale))).toBe("CONTRACT_FIELDS_REQUIRED");
    expect(code(() => validateSubmissionValues({ ...sale, salePrice: n(500_000_000) }))).toBeNull();
    expect(code(() => validateSubmissionValues({ ...sale, salePrice: n(500_000_000), monthlyRent: n(1) }))).toBe("MONTHLY_RENT_NOT_ALLOWED");
  });
  it("payment completion cannot be in the future", () => {
    const now = new Date("2026-12-20T00:00:00Z");
    expect(code(() => validateSubmissionValues({ ...LEASE, paymentCompletedAt: new Date("2026-12-19T00:00:00Z") }, now))).toBeNull();
    expect(code(() => validateSubmissionValues({ ...LEASE, paymentCompletedAt: new Date("2026-12-21T00:00:00Z") }, now))).toBe("PAYMENT_IN_FUTURE");
  });
});
