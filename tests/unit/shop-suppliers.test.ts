/**
 * 상품공급자·판매자 (owner decision 2026-12-09) — pure: margin, platform share, purchase cost reversal, supplier
 * statement totals, revenue breakdown, RBAC, and the cost price never leaking through staff / customer serializers.
 */
import { describe, expect, it } from "vitest";
import {
  costReversal, itemMarginEstimate, itemReturned, marginOf, originalCost, platformShareOf, purchaseFlag, supplierStatementTotals,
} from "@/server/commerce/purchase";
import { addRevenueRow, newRevenueAcc, revenueView } from "@/server/commerce/settlement";
import { toPublicContent, toPublicContentCard, toStaffContent, toStaffContentRow } from "@/server/content/serialize";
import type { ContentFull } from "@/server/content/repo";
import { ADMIN_ONLY_FIELDS } from "@/server/content/schemas";
import { can, ROLE_PERMISSIONS, type Role } from "@/server/rbac/permissions";

const B = (n: number) => BigInt(n);

describe("margin (매출이익)", () => {
  it("sale − cost, ratio in bp (truncated toward zero); negative margins stay negative", () => {
    expect(marginOf(B(100_000), B(62_000), B(100_000))).toEqual({ amount: B(38_000), bp: 3800 });
    expect(marginOf(B(100_000), B(120_000), B(100_000))).toEqual({ amount: B(-20_000), bp: -2000 });
    expect(marginOf(B(30_000), B(10_000), B(33_333))).toEqual({ amount: B(20_000), bp: 6000 });
    expect(marginOf(B(0), B(0), B(0)).bp).toBeNull();
    expect(itemMarginEstimate(B(50_000), null)).toBeNull();
    expect(itemMarginEstimate(B(50_000), B(45_500))).toEqual({ amount: B(4_500), bp: 900 });
  });

  it("platform share of a PLATFORM order = platform rows (+VAT) + unresolved shares + remainder; payee rows (QR store …) excluded", () => {
    const rows = [
      { accountId: null, isSupplierRemainder: false, amount: B(10_000), vatAmount: B(1_000), note: null, resolver: "PLATFORM" },
      // QR store with a payee and a 5% share: another party's money
      { accountId: "store_1", isSupplierRemainder: false, amount: B(5_000), vatAmount: B(0), note: null, resolver: "ATTRIBUTED_STORE" },
      // interpreter share without payee, kept by the platform (snapshot rule)
      { accountId: null, isSupplierRemainder: false, amount: B(2_000), vatAmount: B(0), note: "UNRESOLVED_TO_PLATFORM", resolver: "ASSIGNED_INTERPRETER" },
      // HOLD (older snapshot): not the platform's
      { accountId: null, isSupplierRemainder: false, amount: B(700), vatAmount: B(0), note: null, resolver: "ASSIGNED_INTERPRETER" },
      { accountId: null, isSupplierRemainder: true, amount: B(81_300), vatAmount: B(0), note: null, resolver: "PRODUCT_SUPPLIER" },
    ];
    expect(platformShareOf(rows)).toBe(B(94_300)); // 100,000 − 5,000 (store) − 700 (held)
    expect(marginOf(platformShareOf(rows), B(60_000), B(100_000))).toEqual({ amount: B(34_300), bp: 3430 });
  });

  it("purchase flag: SELLER items n/a; PLATFORM without source / cost flagged", () => {
    expect(purchaseFlag("SELLER", { source: null, shopSupplierId: null, unitCost: null })).toBeNull();
    expect(purchaseFlag("PLATFORM", { source: null, shopSupplierId: null, unitCost: null })).toBe("SOURCE_MISSING");
    expect(purchaseFlag("PLATFORM", { source: "SUPPLIER", shopSupplierId: "s1", unitCost: null })).toBe("COST_MISSING");
    expect(purchaseFlag("PLATFORM", { source: "OWN_STOCK", shopSupplierId: null, unitCost: B(0) })).toBeNull();
  });
});

describe("snapshot cost → payable rows", () => {
  it("ORIGINAL at fulfilment = frozen unit cost × qty; supplier only for SUPPLIER; none without cost", () => {
    expect(originalCost({ purchaseSource: "SUPPLIER", shopSupplierId: "sup1", unitCost: B(40_000), qty: 2 })).toEqual({ qty: 2, unitCost: B(40_000), amount: B(80_000), shopSupplierId: "sup1" });
    expect(originalCost({ purchaseSource: "OWN_STOCK", shopSupplierId: null, unitCost: B(40_000), qty: 1 })).toMatchObject({ amount: B(40_000), shopSupplierId: null });
    expect(originalCost({ purchaseSource: null, shopSupplierId: null, unitCost: null, qty: 1 })).toBeNull();
    // the frozen order value is used — a later item cost edit does not enter here (the order row is immutable)
  });

  it("refund reversal: full reversal of what is recognised, once", () => {
    const orig = { qty: 1, unitCost: B(40_000), amount: B(40_000), shopSupplierId: "sup1" };
    expect(costReversal([orig])).toEqual({ qty: -1, unitCost: B(40_000), amount: B(-40_000), shopSupplierId: "sup1" });
    expect(costReversal([orig, { ...orig, qty: -1, amount: B(-40_000) }])).toBeNull();
    expect(costReversal([])).toBeNull();
  });

  it("item returned? before receipt never (nothing payable); same-day unopened / restocked yes; override partial no; explicit wins", () => {
    expect(itemReturned({ fulfilled: false, ruleCode: "SHOP_BEFORE_RECEIPT", restockedQty: 1 })).toBe(false);
    expect(itemReturned({ fulfilled: true, ruleCode: "SHOP_SAME_DAY_UNOPENED", restockedQty: 0 })).toBe(true);
    expect(itemReturned({ fulfilled: true, ruleCode: "ADMIN_OVERRIDE", restockedQty: 1 })).toBe(true);
    expect(itemReturned({ fulfilled: true, ruleCode: "ADMIN_OVERRIDE", restockedQty: 0 })).toBe(false);
    expect(itemReturned({ fulfilled: true, explicit: false, ruleCode: "SHOP_SAME_DAY_UNOPENED", restockedQty: 1 })).toBe(false);
    expect(itemReturned({ fulfilled: true, explicit: true, ruleCode: "ADMIN_OVERRIDE", restockedQty: 0 })).toBe(true);
  });

  it("supplier statement totals: gross − returns = net, orders / returns counted", () => {
    const t = supplierStatementTotals([
      { orderId: "o1", kind: "ORIGINAL", amount: B(40_000) },
      { orderId: "o2", kind: "ORIGINAL", amount: B(25_000) },
      { orderId: "o0", kind: "ADJUSTMENT", amount: B(-30_000) },
    ]);
    expect(t).toEqual({ gross: B(65_000), returns: B(30_000), net: B(35_000), orderIds: ["o1", "o2", "o0"], returnCount: 1 });
    expect(supplierStatementTotals([{ orderId: "o0", kind: "ADJUSTMENT", amount: B(-30_000) }]).net).toBe(B(-30_000));
  });
});

describe("platform revenue = seller-item fees + platform-item margins (+ ads)", () => {
  it("seller orders: platform fee rows only (VAT excluded); PLATFORM orders: share − cost; legacy no-cost orders flagged", () => {
    const acc = newRevenueAcc();
    const seller = { sellerType: "SELLER", kind: "SHOP", unitCost: null } as never;
    addRevenueRow(acc, { orderId: "s1", accountId: null, isSupplierRemainder: false, amount: B(12_000), vatAmount: B(1_200), note: null, resolver: "PLATFORM", order: seller });
    addRevenueRow(acc, { orderId: "s1", accountId: "u1", isSupplierRemainder: true, amount: B(106_800), vatAmount: B(0), note: null, resolver: "PRODUCT_SUPPLIER", order: seller });
    const plat = { sellerType: "PLATFORM", kind: "SHOP", unitCost: B(60_000) } as never;
    addRevenueRow(acc, { orderId: "p1", accountId: null, isSupplierRemainder: false, amount: B(10_000), vatAmount: B(1_000), note: null, resolver: "PLATFORM", order: plat });
    addRevenueRow(acc, { orderId: "p1", accountId: null, isSupplierRemainder: true, amount: B(89_000), vatAmount: B(0), note: null, resolver: "PRODUCT_SUPPLIER", order: plat });
    const legacy = { sellerType: "PLATFORM", kind: "SHOP", unitCost: null } as never;
    addRevenueRow(acc, { orderId: "L1", accountId: null, isSupplierRemainder: true, amount: B(50_000), vatAmount: B(0), note: null, resolver: "PRODUCT_SUPPLIER", order: legacy });
    acc.purchaseCost = B(60_000);
    const v = revenueView(acc, B(300_000));
    expect(v).toEqual({
      sellerItemFees: 12_000, platformItemShare: 100_000, purchaseCost: 60_000, platformItemMargin: 40_000, total: 352_000, adFees: 300_000,
      travelCommission: 0, travelBookings: 0, realEstateAd: 0, realEstateAdContracts: 0, costMissing: { orders: 1, platformShare: 50_000 },
    });
    // agency travel-booking commission (VAT excluded) is part of the platform's revenue
    const t = revenueView(acc, B(300_000), B(20_000), 2);
    expect([t.travelCommission, t.travelBookings, t.total]).toEqual([20_000, 2, 372_000]);
    // 부동산 광고 수익 (2026-12-12): platform share of received broker ad fees
    const re = revenueView(acc, B(300_000), B(20_000), 2, { platform: B(266_668), count: 1 });
    expect([re.realEstateAd, re.realEstateAdContracts, re.total]).toEqual([266_668, 1, 638_668]);
    // a return reverses the cost (negative cost row) together with the split adjustments → margin can go negative
    acc.purchaseCost = B(120_000);
    expect(revenueView(acc).platformItemMargin).toBe(-20_000);
  });
});

// ───────────────────────────── cost never leaks ─────────────────────────────

const NOW = new Date("2026-12-09T00:00:00Z");
function shopItem(row: Partial<ContentFull["row"]> = {}): ContentFull {
  const i18n = (lang: "ko" | "zh_CN", title: string) => ({
    id: `i_${lang}`, ownerType: "SHOP_ITEM", ownerId: "it1", lang, title, desc: "설명", tags: [], extra: {}, source: lang === "ko" ? "original" : "human",
    reviewStatus: lang === "ko" ? "draft" : "published", reviewedBy: null, reviewedAt: null, sourceChangedAt: null, machineSuggestion: null, updatedBy: null, createdAt: NOW, updatedAt: NOW,
  });
  return {
    type: "SHOP_ITEM",
    row: {
      id: "it1", status: "approved", sort: 0, createdBy: "a", updatedBy: null, submittedAt: NOW, approvedBy: "a", approvedAt: NOW, rejectReason: null, hiddenAt: null, createdAt: NOW, updatedAt: NOW,
      cat: "living", cond: "NEW", price: B(98_765), sellerType: "PLATFORM", sellerId: null, official: true, authCertified: false, stock: 3, linkUrl: null,
      purchaseSource: "SUPPLIER", shopSupplierId: "sup_secret_1", unitCost: B(54_321), ...row,
    },
    i18n: [i18n("ko", "상품"), i18n("zh_CN", "商品")] as never,
    media: [],
  };
}
const leaks = (x: unknown) => {
  const j = JSON.stringify(x);
  return j.includes("54321") || j.includes("unitCost") || j.includes("sup_secret_1") || j.includes("purchase");
};

describe("cost price is ADMIN-only (serializers)", () => {
  it("ADMIN staff view carries the purchase block (cost, supplier, flag, margin estimate)", () => {
    const v = toStaffContent(shopItem(), "ADMIN") as { purchase?: unknown };
    expect(v.purchase).toEqual({ source: "SUPPLIER", shopSupplierId: "sup_secret_1", unitCost: 54_321, flag: null, marginEstimate: { amount: 44_444, bp: 4499 } });
    expect((toStaffContentRow(shopItem({ unitCost: null }), "ADMIN") as { purchase?: { flag: string } }).purchase?.flag).toBe("COST_MISSING");
  });

  it.each(["SELLER", "INTERPRETER", "AGENCY", "ADVERTISER", "BROKER", "STORE"] as Role[])("%s staff view / list row: no cost, no supplier", (role) => {
    expect(leaks(toStaffContent(shopItem(), role))).toBe(false);
    expect(leaks(toStaffContentRow(shopItem(), role))).toBe(false);
  });

  it("list row without a viewer role and customer views (zh-CN / ko, detail + card) never include it", () => {
    expect(leaks(toStaffContentRow(shopItem()))).toBe(false);
    for (const lang of ["zh-CN", "ko"] as const) {
      expect(toPublicContent(shopItem(), lang)).not.toBeNull();
      expect(leaks(toPublicContent(shopItem(), lang))).toBe(false);
      expect(leaks(toPublicContentCard(shopItem(), lang))).toBe(false);
    }
  });

  it("RBAC: supplier:manage is ADMIN only; purchase fields are ADMIN-only body keys", () => {
    for (const r of Object.keys(ROLE_PERMISSIONS) as Role[]) expect(can(r, "supplier:manage")).toBe(r === "ADMIN");
    expect(ADMIN_ONLY_FIELDS.SHOP_ITEM).toEqual(expect.arrayContaining(["purchaseSource", "shopSupplierId", "unitCost"]));
  });
});
