/**
 * Owner decisions 2026-12-10 — DB flow (hand-computed numbers):
 *  1. ad fee revenue: platform share of PAID invoices, in the INVOICE month (also after the month is closed)
 *  2a. 지급 대상 합계 = 판매자·당사자 payouts + 상품 공급자 statements (with breakdown)
 *  2b. supplier list: last month / this month purchase totals; due day from payout.dueDay (5)
 *  2d. 매입가 일괄 입력: ADMIN only, same validation as the item editor, all-or-nothing, audited, order costs untouched
 *  3. fee rule DRAFT: migrated draft with the 2021-10-19 national housing caps is not in force; activation only via the
 *     activate API (reason, effectiveFrom ≥ now); immutability kept; contracts can't use a draft; outdated drafts refused.
 * THROWAWAY database only (`prisma migrate deploy` + `prisma db seed`); skipped unless M15_TEST_DATABASE_URL is set.
 * Months 2026-04 / 2026-05 (past, closable).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/server/errors";
import type { Actor } from "@/server/rbac/ownership";
import { DRAFT_2021_HOUSING } from "./fixtures/fee-2021-caps";

vi.mock("next/server", async (orig) => {
  const m = await orig<typeof import("next/server")>();
  return { ...m, connection: async () => {}, after: (fn: () => unknown) => { void Promise.resolve().then(fn); } };
});

const URL = process.env.M15_TEST_DATABASE_URL;
const d = URL ? describe : describe.skip;
if (URL) process.env.DATABASE_URL = URL;

async function fail(p: Promise<unknown>): Promise<{ code: string; details?: unknown } | null> {
  try {
    await p;
    return null;
  } catch (e) {
    if (e instanceof ApiError) return { code: e.code, details: e.details };
    if (e instanceof Error && e.name === "ZodError") return { code: "ZOD" };
    if (e instanceof Error) return { code: /(IMMUTABLE_\w+|DRAFT_FEE_RULE): /.exec(e.message)?.[1] ?? e.constructor.name + ":" + e.message.slice(0, 300) };
    throw e;
  }
}
const code = async (p: Promise<unknown>) => (await fail(p))?.code ?? null;

d("owner decisions 2026-12-10 (DB)", () => {
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let SUP: typeof import("@/server/commerce/suppliers");
  let BULK: typeof import("@/server/commerce/purchase-bulk");
  let O: typeof import("@/server/commerce/orders");
  let ST: typeof import("@/server/commerce/settlement");
  let PI: typeof import("@/server/commerce/partner-invoices");
  let C: typeof import("@/server/content/service");
  let FR: typeof import("@/server/settlement/fee-rules");
  let admin: Actor, seller: Actor, store: Actor, agency: Actor, customer: Actor;
  let supA = "", supOff = "";

  const u = async (where: { email?: string; wechatId?: string }) => {
    const x = await db.user.findFirstOrThrow({ where });
    return { id: x.id, role: x.role, officeId: x.officeId, storeId: x.storeId, agencyId: x.agencyId, partnerId: x.partnerId } as Actor;
  };
  async function publish(id: string) {
    await db.contentI18n.upsert({
      where: { ownerType_ownerId_lang: { ownerType: "SHOP_ITEM", ownerId: id, lang: "zh_CN" } },
      create: { ownerType: "SHOP_ITEM", ownerId: id, lang: "zh_CN", title: `商品 ${id}`, desc: "", tags: [], reviewStatus: "published", source: "human" },
      update: {},
    });
    await db.shopItem.update({ where: { id }, data: { status: "approved", approvedAt: new Date(), approvedBy: admin.id } });
  }
  const order = async (itemId: string) => (await O.createOrder(db, admin as never, { kind: "SHOP", itemId, userId: customer.id, storeId: "seed_store_1" })).order;
  const pay = (id: string, at: string, amount: number) => O.confirmPayment(db, admin as never, id, { method: "TRANSFER", amount, paidAt: at, reference: "bank" });
  const fulfil = (id: string, at: string) => O.fulfilOrder(db, admin as never, id, { fulfilledAt: at });
  const base = { cat: "living", cond: "NEW", stock: 5 };

  beforeAll(async () => {
    db = (await import("@/server/db")).getDb();
    SUP = await import("@/server/commerce/suppliers");
    BULK = await import("@/server/commerce/purchase-bulk");
    O = await import("@/server/commerce/orders");
    ST = await import("@/server/commerce/settlement");
    PI = await import("@/server/commerce/partner-invoices");
    C = await import("@/server/content/service");
    FR = await import("@/server/settlement/fee-rules");
    admin = await u({ email: "admin@m15.local" });
    seller = await u({ email: "seller1@m15.local" });
    store = await u({ email: "store1@m15.local" });
    agency = await u({ email: "agency1@m15.local" });
    customer = await u({ wechatId: "demo_wechat_01" });
    supA = (await SUP.createSupplier(db, admin, { name: "예시 매입처 A" })).id;
    supOff = (await SUP.createSupplier(db, admin, { name: "거래 중지 매입처", active: false })).id;
  });
  afterAll(async () => {
    await db?.$disconnect();
  });

  // ───────────── 3. fee rule draft ─────────────

  let draftNo = 0;

  it("migrated draft: national 2021 housing caps, other rules copied, NOT in force", async () => {
    const cur = (await FR.getFeeRuleVersionAt(db))!;
    const draft = (await db.feeRuleVersion.findUniqueOrThrow({ where: { id: "frv_draft_20211019_national" } }));
    draftNo = draft.version;
    expect(draft).toMatchObject({ status: "DRAFT", effectiveFrom: null, note: "2021-10-19 개정 시행규칙 기준 — 제주 조례 원문 대조 후 적용" });
    expect(cur.status).toBe("ACTIVE");
    expect(cur.version).toBeLessThan(draftNo);
    const v = (await FR.getFeeRuleVersionByNumber(db, draftNo))!;
    const housing = v.brackets.filter((b) => b.propertyClass === "HOUSING").map((b) => [b.dealKind, Number(b.minAmount), b.maxAmount === null ? null : Number(b.maxAmount), b.rateBp, b.capAmount === null ? null : Number(b.capAmount)]);
    const want = (k: string) => DRAFT_2021_HOUSING.filter((r) => r[0] === k);
    expect(housing.filter((r) => r[0] === "SALE")).toEqual(want("SALE"));
    expect(housing.filter((r) => r[0] === "LEASE")).toEqual(want("LEASE"));
    expect(v.brackets.every((b) => !b.negotiable || b.propertyClass !== "HOUSING")).toBe(true);
    // non-housing brackets, splits and settings equal the version in force
    const strip = (c: ReturnType<typeof FR.versionToContent>) => ({ ...c, note: null, brackets: c.brackets.filter((b) => b.propertyClass !== "HOUSING") });
    expect(strip(FR.versionToContent(v))).toEqual(strip(FR.versionToContent(cur)));
    const ov = await FR.feeRulesOverview(db);
    expect(ov.current!.version).toBe(cur.version);
    expect(ov.drafts).toEqual([draftNo]);
    expect(ov.versions.find((h) => h.version === draftNo)).toMatchObject({ status: "DRAFT", effectiveFrom: null });
  });

  it("draft: immutable rows; contracts cannot reference it; only admins may write rules", async () => {
    expect(await code(db.$executeRawUnsafe(`UPDATE fee_rule_versions SET rounding_unit = 10 WHERE id = 'frv_draft_20211019_national'`))).toBe("IMMUTABLE_VERSION");
    expect(await code(db.$executeRawUnsafe(`UPDATE fee_rule_versions SET status = 'ACTIVE', effective_from = NOW(), activated_at = NOW(), activated_by = 'x', reason = 'changed' WHERE id = 'frv_draft_20211019_national'`))).toBe("IMMUTABLE_VERSION");
    expect(await code(db.$executeRawUnsafe(`DELETE FROM fee_rule_versions WHERE id = 'frv_draft_20211019_national'`))).toBe("IMMUTABLE_VERSION");
    expect(await code(db.$executeRawUnsafe(`UPDATE fee_brackets SET rate_bp = 1 WHERE version_id = 'frv_draft_20211019_national'`))).toBe("IMMUTABLE_VERSION");
    const cur = (await FR.getFeeRuleVersionAt(db))!;
    expect(await code(db.$executeRawUnsafe(`UPDATE fee_rule_versions SET status = 'DRAFT', effective_from = NULL WHERE id = '${cur.id}'`))).toBe("IMMUTABLE_VERSION");
    expect(await code(db.$executeRawUnsafe(`INSERT INTO contracts (id, fee_rule_version_id) VALUES ('c_draft_test', 'frv_draft_20211019_national')`))).toBe("DRAFT_FEE_RULE");
    const { can } = await import("@/server/rbac/permissions");
    for (const r of ["BROKER", "INTERPRETER", "STORE", "SELLER", "AGENCY", "ADVERTISER", "CUSTOMER"] as const) expect(can(r, "feerules:write")).toBe(false);
  });

  it("activation: reason required, not retroactive, only drafts; future start keeps the old version in force until then", async () => {
    const before = (await FR.getFeeRuleVersionAt(db))!.version;
    expect(await code(FR.activateFeeRuleVersion(db, draftNo, {}, admin as never))).toBe("ZOD");
    expect(await code(FR.activateFeeRuleVersion(db, draftNo, { reason: "x", effectiveFrom: "2026-01-01T00:00:00+09:00" }, admin as never))).toBe("EFFECTIVE_FROM_IN_PAST");
    expect(await code(FR.activateFeeRuleVersion(db, before, { reason: "x" }, admin as never))).toBe("NOT_DRAFT");
    expect(await code(FR.activateFeeRuleVersion(db, 9999, { reason: "x" }, admin as never))).toBe("NOT_FOUND");
    const start = new Date(Date.now() + 24 * 3600 * 1000);
    const out = await FR.activateFeeRuleVersion(db, draftNo, { reason: "제주 조례 원문 대조 완료", effectiveFrom: start.toISOString() }, admin as never, "ip");
    expect(out).toMatchObject({ version: draftNo, status: "ACTIVE", effectiveFrom: start.toISOString(), activatedBy: admin.id });
    expect((await FR.getFeeRuleVersionAt(db))!.version).toBe(before); // not yet
    expect((await FR.getFeeRuleVersionAt(db, new Date(start.getTime() + 1000)))!.version).toBe(draftNo);
    expect(await code(FR.activateFeeRuleVersion(db, draftNo, { reason: "again" }, admin as never))).toBe("NOT_DRAFT");
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "feeRules.version.activate", targetId: "frv_draft_20211019_national" } });
    expect(audit.after).toMatchObject({ status: "ACTIVE", reason: "제주 조례 원문 대조 완료" });
    // once active, immutable again
    expect(await code(db.$executeRawUnsafe(`UPDATE fee_rule_versions SET effective_from = NOW() WHERE id = 'frv_draft_20211019_national'`))).toBe("IMMUTABLE_VERSION");
  });

  it("drafts from the API; a draft made before a newer version is refused (DRAFT_OUTDATED)", async () => {
    expect(await code(FR.deriveFeeRuleVersionFromBody(db, { reason: "x", draft: true, effectiveFrom: new Date(Date.now() + 3600_000).toISOString(), changes: { note: "y" } }, admin as never))).toBe("DRAFT_NO_EFFECTIVE_FROM");
    const dr = await FR.deriveFeeRuleVersionFromBody(db, { reason: "초안 테스트", draft: true, changes: { note: "초안 메모" } }, admin as never);
    expect(dr).toMatchObject({ status: "DRAFT", effectiveFrom: null });
    expect(await db.auditLog.count({ where: { action: "feeRules.version.createDraft", targetId: dr.id } })).toBe(1);
    const inForce = (await FR.getFeeRuleVersionAt(db))!.version;
    expect(inForce).not.toBe(dr.version);
    const newer = await FR.deriveFeeRuleVersionFromBody(db, { reason: "다른 변경", changes: { note: "새 메모" } }, admin as never);
    expect(newer.status).toBe("ACTIVE");
    const f = await fail(FR.activateFeeRuleVersion(db, dr.version, { reason: "x" }, admin as never));
    expect(f).toMatchObject({ code: "DRAFT_OUTDATED", details: { newer: [newer.version] } });
  });

  // ───────────── 2d. bulk purchase cost ─────────────

  let legacy1 = "", legacy2 = "", legacy3 = "", costed = "", sellerItem = "", oLegacy = "";

  it("매입가 일괄 입력: list = PLATFORM items without purchase info; ADMIN only", async () => {
    legacy1 = (await C.createContent(admin, "SHOP_ITEM", { ...base, price: 100_000, ko: { title: "예전 상품 1" } }, "ip")).item.id;
    legacy2 = (await C.createContent(admin, "SHOP_ITEM", { ...base, price: 30_000, ko: { title: "예전 상품 2" } }, "ip")).item.id;
    legacy3 = (await C.createContent(admin, "SHOP_ITEM", { ...base, price: 50_000, ko: { title: "예전 상품 3" } }, "ip")).item.id;
    costed = (await C.createContent(admin, "SHOP_ITEM", { ...base, price: 80_000, purchaseSource: "OWN_STOCK", unitCost: 40_000, ko: { title: "매입가 있음" } }, "ip")).item.id;
    sellerItem = (await C.createContent(admin, "SHOP_ITEM", { ...base, price: 120_000, sellerType: "SELLER", sellerId: seller.id, ko: { title: "판매자 상품" } }, "ip")).item.id;
    for (const a of [seller, store, agency, customer]) {
      expect(await code(BULK.listItemsWithoutCost(db, a))).toBe("FORBIDDEN");
      expect(await code(BULK.bulkSetPurchaseCosts(db, a, { rows: [] }))).toBe("FORBIDDEN");
    }
    const l = await BULK.listItemsWithoutCost(db, admin);
    const ids = l.items.map((i) => i.id);
    expect(ids).toEqual(expect.arrayContaining([legacy1, legacy2, legacy3]));
    expect(ids).not.toContain(costed);
    expect(ids).not.toContain(sellerItem);
    expect(l.items.find((i) => i.id === legacy1)).toMatchObject({ title: "예전 상품 1", price: 100_000, unitCost: null });
    expect(l.suppliers.map((s) => s.id)).toEqual(expect.arrayContaining([supA, supOff]));
    // an order of a legacy item before the cost is entered: cost null, frozen
    await publish(legacy1);
    oLegacy = (await order(legacy1)).id;
    expect((await db.order.findUniqueOrThrow({ where: { id: oLegacy } })).unitCost).toBeNull();
  });

  it("all-or-nothing: any invalid row → nothing saved, every row error reported", async () => {
    const l = await BULK.listItemsWithoutCost(db, admin);
    const at = (id: string) => l.items.find((i) => i.id === id)?.updatedAt ?? new Date().toISOString();
    const costedAt = (await db.shopItem.findUniqueOrThrow({ where: { id: costed } })).updatedAt.toISOString();
    const sellerAt = (await db.shopItem.findUniqueOrThrow({ where: { id: sellerItem } })).updatedAt.toISOString();
    const f = await fail(BULK.bulkSetPurchaseCosts(db, admin, {
      rows: [
        { itemId: legacy1, purchaseSource: "SUPPLIER", shopSupplierId: supA, unitCost: 60_000, updatedAt: at(legacy1) }, // valid
        { itemId: legacy2, purchaseSource: "SUPPLIER", shopSupplierId: supOff, unitCost: 10_000, updatedAt: at(legacy2) }, // inactive supplier
        { itemId: legacy3, purchaseSource: "SUPPLIER", unitCost: 10_000, updatedAt: at(legacy3) }, // no supplier
        { itemId: costed, purchaseSource: "OWN_STOCK", unitCost: 1, updatedAt: costedAt }, // already has cost
        { itemId: sellerItem, purchaseSource: "OWN_STOCK", unitCost: 1, updatedAt: sellerAt }, // seller item
        { itemId: "nope", purchaseSource: "OWN_STOCK", unitCost: 1, updatedAt: costedAt },
        { itemId: legacy1, purchaseSource: "OWN_STOCK", unitCost: 1, updatedAt: at(legacy1) }, // duplicate
      ],
    }, "ip"));
    expect(f?.code).toBe("BULK_INVALID");
    expect((f!.details as { rows: { index: number; code: string }[] }).rows.map((r) => [r.index, r.code])).toEqual([
      [1, "SUPPLIER_INACTIVE"], [2, "SUPPLIER_REQUIRED"], [3, "ITEM_HAS_PURCHASE_INFO"], [4, "PURCHASE_NOT_FOR_SELLER"], [5, "ITEM_NOT_FOUND"], [6, "DUPLICATE_ITEM"],
    ]);
    expect((await db.shopItem.findUniqueOrThrow({ where: { id: legacy1 } })).unitCost).toBeNull(); // valid row not saved either
    expect(await db.auditLog.count({ where: { action: "content.edit.purchase_bulk" } })).toBe(0);
    // stale updatedAt and missing cost
    const g = await fail(BULK.bulkSetPurchaseCosts(db, admin, { rows: [
      { itemId: legacy1, purchaseSource: "OWN_STOCK", unitCost: 1, updatedAt: "2026-01-01T00:00:00.000Z" },
      { itemId: legacy2, purchaseSource: "OWN_STOCK", unitCost: null, updatedAt: at(legacy2) },
    ] }));
    expect((g!.details as { rows: { code: string }[] }).rows.map((r) => r.code)).toEqual(["STATUS_CHANGED", "UNIT_COST_REQUIRED"]);
    expect(await code(BULK.bulkSetPurchaseCosts(db, admin, { rows: [{ itemId: legacy1, purchaseSource: "OWN_STOCK", unitCost: -1, updatedAt: at(legacy1) }] }))).toBe("ZOD");
  });

  it("valid rows saved together, audited per item; earlier order keeps cost null; new orders get the cost", async () => {
    const l = await BULK.listItemsWithoutCost(db, admin);
    const at = (id: string) => l.items.find((i) => i.id === id)!.updatedAt;
    const r = await BULK.bulkSetPurchaseCosts(db, admin, { rows: [
      { itemId: legacy1, purchaseSource: "SUPPLIER", shopSupplierId: supA, unitCost: 60_000, updatedAt: at(legacy1) },
      { itemId: legacy2, purchaseSource: "OWN_STOCK", shopSupplierId: null, unitCost: 35_000, updatedAt: at(legacy2) },
    ] }, "ip");
    expect(r.saved).toBe(2);
    expect(r.items.map((x) => [x.itemId, x.purchaseSource, x.shopSupplierId, x.unitCost, x.warnings])).toEqual([
      [legacy1, "SUPPLIER", supA, 60_000, []],
      [legacy2, "OWN_STOCK", null, 35_000, ["NEGATIVE_MARGIN"]], // 30,000 price < 35,000 cost: allowed, flagged
    ]);
    expect(await db.shopItem.findUniqueOrThrow({ where: { id: legacy1 }, select: { purchaseSource: true, shopSupplierId: true, unitCost: true } })).toEqual({ purchaseSource: "SUPPLIER", shopSupplierId: supA, unitCost: BigInt(60_000) });
    const audits = await db.auditLog.findMany({ where: { action: "content.edit.purchase_bulk" }, orderBy: { at: "asc" } });
    expect(audits.map((a) => a.targetId).sort()).toEqual([legacy1, legacy2].sort());
    expect(audits.find((a) => a.targetId === legacy1)!.before).toEqual({ purchaseSource: null, shopSupplierId: null, unitCost: null });
    expect((await BULK.listItemsWithoutCost(db, admin)).items.map((i) => i.id)).not.toContain(legacy1);
    // the order placed before stays without cost (frozen snapshot); a new order gets 60,000
    expect((await db.order.findUniqueOrThrow({ where: { id: oLegacy } })).unitCost).toBeNull();
    const o2 = await order(legacy1);
    expect(o2.purchase).toMatchObject({ source: "SUPPLIER", unitCost: 60_000 });
    // a second bulk entry for the same item is refused (use the item editor)
    const again = await fail(BULK.bulkSetPurchaseCosts(db, admin, { rows: [{ itemId: legacy1, purchaseSource: "OWN_STOCK", unitCost: 1, updatedAt: new Date().toISOString() }] }));
    expect((again!.details as { rows: { code: string }[] }).rows[0]!.code).toBe("ITEM_HAS_PURCHASE_INFO");
  });

  // ───────────── 1 + 2a + 2b. closing figures (month 2026-05) ─────────────

  let oSup = "", oSeller = "";

  it("orders fulfilled in 2026-05: supplier list shows last / this month purchase totals", async () => {
    await publish(sellerItem);
    oSup = (await order(legacy1)).id; // 100,000, cost 60,000 → supplier A
    await pay(oSup, "2026-05-10T10:00:00+09:00", 100_000);
    await fulfil(oSup, "2026-05-12T10:00:00+09:00");
    oSeller = (await order(sellerItem)).id; // 120,000 → seller net 120,000 − 12,000 − 1,200 = 106,800
    await pay(oSeller, "2026-05-10T10:00:00+09:00", 120_000);
    await fulfil(oSeller, "2026-05-13T10:00:00+09:00");

    const june = await SUP.listSuppliers(db, admin, new Date("2026-06-15T03:00:00Z"));
    expect(june).toMatchObject({ month: "2026-06", lastMonth: "2026-05", payoutDueDay: 5 });
    expect(june.items.find((x) => x.id === supA)).toMatchObject({ payableLastMonth: 60_000, payableThisMonth: 0, unsettled: 60_000 });
    const may = await SUP.listSuppliers(db, admin, new Date("2026-05-20T03:00:00Z"));
    expect(may.items.find((x) => x.id === supA)).toMatchObject({ payableLastMonth: 0, payableThisMonth: 60_000 });
  });

  it("ad fees: platform share of PAID invoices in the invoice month (not the paid month)", async () => {
    const { putProductSplit } = await import("@/server/settlement/product-fee-splits");
    await putProductSplit(db, admin as never, "PARTNER", "seed_partner_1", {
      reason: "테스트: 광고 배분",
      rows: [{ partyTypeId: "pt_store", mode: "PCT", valueBp: 2000 }, { partyTypeId: "pt_platform", mode: "FIXED", amountWon: 50_000 }],
    });
    // 500,000: QR store 20% = 100,000 · platform FIXED 50,000 · remainder 350,000 → platform share 400,000
    const inv = await PI.createPartnerInvoice(db, admin as never, { partnerId: "seed_partner_1", month: "2026-05", amount: 500_000 });
    expect(inv.splitSnapshot).toMatchObject({ platformRemainder: 350_000 });
    await PI.payPartnerInvoice(db, admin as never, inv.id, { paidAt: "2026-06-03T10:00:00+09:00", method: "TRANSFER" }); // paid in June
    const unpaid = await PI.createPartnerInvoice(db, admin as never, { partnerId: "seed_partner_2", month: "2026-05", amount: 100_000 }); // no split, not paid

    const may = await ST.commerceMonthOverview(db, { month: "2026-05" });
    expect(may.ads).toEqual({ invoices: 1, amount: 500_000, platformShare: 400_000, vat: 50_000 });
    expect(may.revenue.adFees).toBe(400_000);
    expect((await ST.commerceMonthOverview(db, { month: "2026-06" })).revenue.adFees).toBe(0);
    const sum = await ST.commerceSummary(db, admin as never, { groupBy: "month", from: "2026-05", to: "2026-06" });
    expect(sum.rows.find((r) => r.key === "2026-05")).toMatchObject({ adFees: 400_000, adGross: 500_000, adVat: 50_000 });
    expect(sum.rows.find((r) => r.key === "2026-06")).toBeUndefined();
    // revenue total = seller fee 12,000 + margin (100,000 − 60,000) + ad 400,000 = 452,000
    expect(may.revenue).toMatchObject({ sellerItemFees: 12_000, platformItemMargin: 40_000, total: 452_000 });

    // 지급 대상 합계 before closing: preview only
    expect(may.payoutDueDay).toBe(5);
    expect(may.payTotals).toMatchObject({ all: 0, preview: { sellers: 106_800, suppliers: 60_000 } });

    // close 2026-05: 지급 대상 합계 = seller 106,800 + supplier 60,000 = 166,800
    const closed = await ST.closeCommerceMonth(db, admin as never, { month: "2026-05" });
    expect(closed.payTotals).toEqual({
      all: 166_800, pending: 166_800, paid: 0,
      sellers: { all: 106_800, pending: 106_800, paid: 0 },
      suppliers: { all: 60_000, pending: 60_000, paid: 0 },
      preview: null,
    });
    expect(closed.supplierStatements[0]).toMatchObject({ status: "CONFIRMED", payable: 60_000, dueDate: "2026-06-05" });
    // closed month: same ad figure as the summary
    expect(closed.revenue.adFees).toBe(400_000);
    await ST.paySupplierStatement(db, admin as never, closed.supplierStatements[0]!.id!, { paidAt: "2026-06-04T10:00:00+09:00", bankRef: "이체-1" });
    const after = await ST.commerceMonthOverview(db, { month: "2026-05" });
    expect(after.payTotals).toMatchObject({ all: 166_800, pending: 106_800, paid: 60_000, suppliers: { pending: 0, paid: 60_000 } });

    // an invoice of the closed month paid later still counts in its invoice month (PAID-only, invoice month)
    await PI.payPartnerInvoice(db, admin as never, unpaid.id, { paidAt: "2026-07-01T10:00:00+09:00", method: "TRANSFER" });
    const later = await ST.commerceMonthOverview(db, { month: "2026-05" });
    expect(later.revenue.adFees).toBe(500_000);
    expect((await ST.commerceSummary(db, admin as never, { groupBy: "month", from: "2026-05", to: "2026-05" })).rows[0]).toMatchObject({ adFees: 500_000, adGross: 600_000 });
  });
});
