/**
 * Owner decisions 2026-12-10 — PURE checks with hand-computed numbers:
 *  1. ad fee revenue = the platform's share of an invoice (adPlatformShare)
 *  2a. 지급 대상 합계 = 판매자·당사자 payouts + 상품 공급자 statements (payTotalsOf)
 *  2b. previous month helper (지난달 매입)
 *  3. the 2021-10-19 national housing caps (draft fee rule) at every bracket edge — the DB test
 *     (owner-decisions-20261210-db.test.ts) asserts the migrated draft equals DRAFT_2021_HOUSING (fixtures/fee-2021-caps.ts).
 */
import { describe, expect, it } from "vitest";
import { adPlatformShare } from "@/server/commerce/partner-invoices";
import { payTotalsOf } from "@/server/commerce/settlement";
import { prevMonth } from "@/server/settlement/months";
import { computeBrokerageFee, type FeeInput, type FeeSnapshot } from "@/server/settlement/engine";
import { DRAFT_2021_HOUSING } from "./fixtures/fee-2021-caps";

const B = (x: number) => BigInt(x);

describe("ad fee revenue: platform share only", () => {
  const resolver = (id: string) => ({ pt_platform: "PLATFORM", pt_store: "ATTRIBUTED_STORE", pt_manual: "MANUAL" })[id];

  it("no split snapshot → the whole amount is the platform's", () => {
    expect(adPlatformShare(B(300_000), null, resolver)).toBe(B(300_000));
  });

  it("split snapshot → remainder + platform rows (no account); other parties' rows excluded", () => {
    // invoice 500,000: QR store 20% = 100,000 (with account) · platform FIXED 50,000 · manual party 30,000 without account
    // remainder = 500,000 − 100,000 − 50,000 − 30,000 = 320,000 → platform share = 320,000 + 50,000 = 370,000
    const snap = {
      versionId: "v", version: 1, platformRemainder: 320_000,
      shares: [
        { partyTypeId: "pt_store", accountKind: "STORE", accountId: "store_1", amount: 100_000 },
        { partyTypeId: "pt_platform", accountKind: null, accountId: null, amount: 50_000 },
        { partyTypeId: "pt_manual", accountKind: null, accountId: null, amount: 30_000 },
      ],
    };
    expect(adPlatformShare(B(500_000), snap, resolver)).toBe(B(370_000));
  });

  it("all of the amount to other parties → platform share 0", () => {
    const snap = { platformRemainder: 0, shares: [{ partyTypeId: "pt_store", accountId: "s", amount: 200_000 }] };
    expect(adPlatformShare(B(200_000), snap, resolver)).toBe(B(0));
  });
});

describe("지급 대상 합계 = 판매자·당사자 + 상품 공급자", () => {
  it("closed month: payouts + CONFIRMED / PAID supplier statements (CARRIED excluded)", () => {
    const t = payTotalsOf(
      [{ status: "PENDING", total: B(106_800) }, { status: "PAID", total: B(50_000) }],
      [{ status: "CONFIRMED", payable: 180_000 }, { status: "PAID", payable: 20_000 }, { status: "CARRIED", payable: -60_000 }],
      null,
    );
    // sellers 156,800 (pending 106,800 · paid 50,000) + suppliers 200,000 (pending 180,000 · paid 20,000)
    expect(t).toEqual({
      all: 356_800, pending: 286_800, paid: 70_000,
      sellers: { all: 156_800, pending: 106_800, paid: 50_000 },
      suppliers: { all: 200_000, pending: 180_000, paid: 20_000 },
      preview: null,
    });
  });

  it("open month: nothing payable yet; preview = positive payables of the preview statements", () => {
    const t = payTotalsOf([], [{ status: "PREVIEW", payable: 180_000 }, { status: "PREVIEW", payable: -10_000 }], [{ payable: 106_800 }, { payable: -5_000 }]);
    expect(t).toMatchObject({ all: 0, pending: 0, paid: 0, preview: { sellers: 106_800, suppliers: 180_000 } });
  });
});

describe("prevMonth", () => {
  it("crosses the year", () => {
    expect(prevMonth("2026-01")).toBe("2025-12");
    expect(prevMonth("2026-12")).toBe("2026-11");
  });
});

describe("draft fee rule: 2021-10-19 national housing caps (hand-computed, FLOOR to 1원)", () => {
  const SNAP: FeeSnapshot = {
    version: 4,
    brackets: DRAFT_2021_HOUSING.map(([dealKind, minAmount, maxAmount, rateBp, capAmount]) => ({ propertyClass: "HOUSING", dealKind, minAmount, maxAmount, rateBp, capAmount, negotiable: false })),
    rentFormula: { monthlyMultiplier: 100, fallbackMultiplier: 70, fallbackThreshold: 50_000_000, annualRentDivisor: 12 },
    splits: [],
    rounding: { mode: "FLOOR", unit: 1 },
    remainderPartyTypeId: "p",
    partyTypes: { p: { code: "P", resolver: "PLATFORM" } },
  };
  const sale = (price: number): FeeInput => ({ dealKind: "SALE", deposit: null, monthlyRent: null, annualRent: null, salePrice: B(price), propertyClass: "HOUSING", paySides: ["BUYER"], agreedRateBp: {}, brokerVatBp: null });
  const lease = (deposit: number, monthly: number | null = null): FeeInput => ({ dealKind: "LEASE", deposit: B(deposit), monthlyRent: monthly === null ? null : B(monthly), annualRent: null, salePrice: null, propertyClass: "HOUSING", paySides: ["TENANT"], agreedRateBp: {}, brokerVatBp: null });
  const fee = (i: FeeInput) => Number(computeBrokerageFee(SNAP, i).sides[0]!.fee);

  const cases: [string, FeeInput, number][] = [
    ["매매 49,999,999 → 0.6% 299,999 → 한도 250,000", sale(49_999_999), 250_000],
    ["매매 40,000,000 → 0.6% 240,000 (한도 미만)", sale(40_000_000), 240_000],
    ["매매 50,000,000 → 0.5% 250,000", sale(50_000_000), 250_000],
    ["매매 199,999,999 → 0.5% 999,999 → 한도 800,000", sale(199_999_999), 800_000],
    ["매매 200,000,000 → 0.4% 800,000", sale(200_000_000), 800_000],
    ["매매 700,000,000 → 0.4% 2,800,000 (예전 표: 0.5% 3,500,000)", sale(700_000_000), 2_800_000],
    ["매매 899,999,999 → 0.4% 3,599,999", sale(899_999_999), 3_599_999],
    ["매매 900,000,000 → 0.5% 4,500,000 (예전 표: 0.9% 이내 협의)", sale(900_000_000), 4_500_000],
    ["매매 1,200,000,000 → 0.6% 7,200,000", sale(1_200_000_000), 7_200_000],
    ["매매 1,500,000,000 → 0.7% 10,500,000", sale(1_500_000_000), 10_500_000],
    ["임대 전세 49,999,999 → 0.5% 249,999 → 한도 200,000", lease(49_999_999), 200_000],
    ["임대 전세 99,999,999 → 0.4% 399,999 → 한도 300,000", lease(99_999_999), 300_000],
    ["임대 전세 100,000,000 → 0.3% 300,000", lease(100_000_000), 300_000],
    ["임대 전세 400,000,000 → 0.3% 1,200,000 (예전 표: 0.4% 1,600,000)", lease(400_000_000), 1_200_000],
    ["임대 전세 600,000,000 → 0.4% 2,400,000 (예전 표: 0.8% 이내 협의)", lease(600_000_000), 2_400_000],
    ["임대 전세 1,200,000,000 → 0.5% 6,000,000", lease(1_200_000_000), 6_000_000],
    ["임대 전세 1,500,000,000 → 0.6% 9,000,000", lease(1_500_000_000), 9_000_000],
    ["임대 월세 1억 + 100만 → 2억 → 0.3% 600,000", lease(100_000_000, 1_000_000), 600_000],
  ];
  for (const [label, input, want] of cases) it(label, () => expect(fee(input)).toBe(want));
});
