/**
 * 상품공급자·판매자 (owner decision 2026-12-09) — DB flow:
 *  supplier CRUD (ADMIN only, audited, PII-logged), item purchase fields (ADMIN only, validation, warnings, never shown to
 *  other roles / customers), platform item with cost → order (snapshot frozen) → fulfil → supplier payable in the
 *  monthly statement → same-day unopened return reversal (also after the month was closed → carried negative),
 *  statement payment marking, own stock (no statement), legacy items without cost (flagged), seller items unchanged.
 * THROWAWAY database only (`prisma migrate deploy` + `prisma db seed`); skipped unless M15_TEST_DATABASE_URL is set.
 * Months 2026-06 / 2026-07 (past, closable).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/server/errors";
import type { Actor } from "@/server/rbac/ownership";

vi.mock("next/server", async (orig) => {
  const m = await orig<typeof import("next/server")>();
  return { ...m, connection: async () => {}, after: (fn: () => unknown) => { void Promise.resolve().then(fn); } };
});

const URL = process.env.M15_TEST_DATABASE_URL;
const d = URL ? describe : describe.skip;
if (URL) process.env.DATABASE_URL = URL;

async function code(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    if (e instanceof ApiError) return e.code;
    if (e instanceof Error && e.name === "ZodError") return "ZOD";
    if (e instanceof Error) return /(IMMUTABLE_\w+|PAYOUT_LOCKED|APPEND_ONLY): /.exec(e.message)?.[1] ?? e.constructor.name + ":" + e.message.slice(0, 300);
    throw e;
  }
}
const noCost = (x: unknown) => {
  const j = JSON.stringify(x);
  return !j.includes("unitCost") && !j.includes("purchase") && !j.includes("60000") && !j.includes("60,000");
};

d("상품공급자·판매자 (DB)", () => {
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let SUP: typeof import("@/server/commerce/suppliers");
  let O: typeof import("@/server/commerce/orders");
  let ST: typeof import("@/server/commerce/settlement");
  let C: typeof import("@/server/content/service");
  let admin: Actor, seller: Actor, agency: Actor, interp: Actor, store: Actor, customer: Actor;
  let supA = "", supB = "";
  let itemSup = "", itemOwn = "", itemLegacy = "", itemSeller = "";

  const u = async (where: { email?: string; wechatId?: string }) => {
    const x = await db.user.findFirstOrThrow({ where });
    return { id: x.id, role: x.role, officeId: x.officeId, storeId: x.storeId, agencyId: x.agencyId, partnerId: x.partnerId } as Actor;
  };
  /** published zh-CN text + approved status (orders need approved items; customers need published text) */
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

  beforeAll(async () => {
    db = (await import("@/server/db")).getDb();
    SUP = await import("@/server/commerce/suppliers");
    O = await import("@/server/commerce/orders");
    ST = await import("@/server/commerce/settlement");
    C = await import("@/server/content/service");
    admin = await u({ email: "admin@m15.local" });
    seller = await u({ email: "seller1@m15.local" });
    agency = await u({ email: "agency1@m15.local" });
    interp = await u({ email: "interp1@m15.local" });
    store = await u({ email: "store1@m15.local" });
    customer = await u({ wechatId: "demo_wechat_01" });
  });
  afterAll(async () => {
    await db?.$disconnect();
  });

  it("supplier CRUD: ADMIN only; create / update audited; full reads PII-logged; list masked", async () => {
    for (const a of [seller, agency, interp, store]) {
      expect(await code(SUP.listSuppliers(db, a))).toBe("FORBIDDEN");
      expect(await code(SUP.createSupplier(db, a, { name: "x" }))).toBe("FORBIDDEN");
      expect(await code(SUP.listSellers(db, a))).toBe("FORBIDDEN");
    }
    expect(await code(SUP.createSupplier(db, admin, { name: " " }))).toBe("ZOD");
    expect(await code(SUP.createSupplier(db, admin, { name: "x", email: "not-an-email" }))).toBe("ZOD");
    const a = await SUP.createSupplier(db, admin, { name: "예시 공급상사", bizRegNo: "000-00-00000", contactName: "담당자 예시", phone: "010-0000-9001", email: "supplier@example.com", bankMemo: "예시은행 000-000", memo: "테스트" }, "ip");
    supA = a.id;
    expect(a).toMatchObject({ name: "예시 공급상사", bizRegNo: "000-00-00000", phone: "010-0000-9001", active: true, items: 0 });
    supB = (await SUP.createSupplier(db, admin, { name: "중지될 공급자" })).id;
    expect(await db.auditLog.count({ where: { action: "shop_supplier.create", targetId: supA } })).toBe(1);
    expect(await db.piiAccessLog.count({ where: { targetType: "shop_supplier", targetId: supA } })).toBeGreaterThan(0);
    await SUP.updateSupplier(db, admin, supB, { active: false, memo: "거래 중지" }, "ip");
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "shop_supplier.update", targetId: supB } });
    expect(audit.before).toEqual({ active: true, memo: "" });
    expect(audit.after).toEqual({ active: false, memo: "거래 중지" });
    const list = await SUP.listSuppliers(db, admin);
    const row = list.items.find((x) => x.id === supA)!;
    expect(row).toMatchObject({ phoneMasked: "*******9001", emailMasked: "s***@example.com", hasBizRegNo: true });
    expect(JSON.stringify(row)).not.toContain("000-000"); // bank memo / business number not in the list
  });

  it("item purchase fields: ADMIN only, validated, warnings; never in seller / interpreter / customer views", async () => {
    // a SELLER cannot send them (403 with the field list), nor set them on its own item
    expect(await code(C.createContent(seller, "SHOP_ITEM", { cat: "living", cond: "NEW", price: 10_000, unitCost: 1 }, "ip"))).toBe("FORBIDDEN");
    const base = { cat: "living", cond: "NEW", price: 100_000, stock: 5, ko: { title: "매입 상품" } };
    expect(await code(C.createContent(admin, "SHOP_ITEM", { ...base, purchaseSource: "SUPPLIER" }, "ip"))).toBe("SUPPLIER_REQUIRED");
    expect(await code(C.createContent(admin, "SHOP_ITEM", { ...base, purchaseSource: "SUPPLIER", shopSupplierId: supB, unitCost: 1 }, "ip"))).toBe("SUPPLIER_INACTIVE");
    expect(await code(C.createContent(admin, "SHOP_ITEM", { ...base, purchaseSource: "OWN_STOCK", shopSupplierId: supA }, "ip"))).toBe("SUPPLIER_NOT_ALLOWED");
    expect(await code(C.createContent(admin, "SHOP_ITEM", { ...base, unitCost: 5 }, "ip"))).toBe("PURCHASE_SOURCE_REQUIRED");
    expect(await code(C.createContent(admin, "SHOP_ITEM", { ...base, purchaseSource: "OWN_STOCK", unitCost: -1 }, "ip"))).toBe("ZOD");
    expect(await code(C.createContent(admin, "SHOP_ITEM", { ...base, price: 0, purchaseSource: "OWN_STOCK", unitCost: 1 }, "ip"))).toBe("PRICE_REQUIRED_FOR_COST");
    expect(await code(C.createContent(admin, "SHOP_ITEM", { ...base, sellerType: "SELLER", sellerId: seller.id, unitCost: 1 }, "ip"))).toBe("PURCHASE_NOT_FOR_SELLER");

    const a = await C.createContent(admin, "SHOP_ITEM", { ...base, purchaseSource: "SUPPLIER", shopSupplierId: supA, unitCost: 60_000 }, "ip");
    itemSup = a.item.id;
    expect(a.warnings).toEqual([]);
    expect((a.item as { purchase?: unknown }).purchase).toEqual({ source: "SUPPLIER", shopSupplierId: supA, unitCost: 60_000, flag: null, marginEstimate: { amount: 40_000, bp: 4000 } });
    const own = await C.createContent(admin, "SHOP_ITEM", { ...base, price: 30_000, purchaseSource: "OWN_STOCK", unitCost: 35_000, ko: { title: "자체 재고" } }, "ip");
    itemOwn = own.item.id;
    expect(own.warnings).toEqual(["NEGATIVE_MARGIN"]);
    const legacy = await C.createContent(admin, "SHOP_ITEM", { ...base, price: 50_000, ko: { title: "예전 플랫폼 상품" } }, "ip");
    itemLegacy = legacy.item.id;
    expect(legacy.warnings).toEqual(["PURCHASE_INFO_MISSING"]);
    // admin creates a seller item on behalf of the seller: ownership stays the seller's
    const s = await C.createContent(admin, "SHOP_ITEM", { ...base, price: 120_000, sellerType: "SELLER", sellerId: seller.id, ko: { title: "판매자 상품" } }, "ip");
    itemSeller = s.item.id;
    expect(s.warnings).toEqual([]);
    expect((await C.getContent(seller, "SHOP_ITEM", itemSeller)).id).toBe(itemSeller);
    expect((s.item as { purchase?: { flag: unknown } }).purchase?.flag).toBeNull();

    // switching a PLATFORM item to SELLER clears the purchase columns (DB check would refuse them anyway)
    const tmp = await C.createContent(admin, "SHOP_ITEM", { ...base, purchaseSource: "OWN_STOCK", unitCost: 1_000, ko: { title: "전환" } }, "ip");
    await C.updateContent(admin, "SHOP_ITEM", tmp.item.id, { sellerType: "SELLER", sellerId: seller.id }, "ip");
    expect(await db.shopItem.findUniqueOrThrow({ where: { id: tmp.item.id }, select: { purchaseSource: true, unitCost: true } })).toEqual({ purchaseSource: null, unitCost: null });
    // seller view of its own item: no cost
    expect(noCost(await C.getContent(seller, "SHOP_ITEM", tmp.item.id))).toBe(true);
    expect(noCost(await C.listContent(seller, "SHOP_ITEM", {}))).toBe(true);

    for (const id of [itemSup, itemOwn, itemLegacy, itemSeller]) await publish(id);
    // interpreter (reads non-draft content for translation) and customers never see it
    expect(noCost(await C.getContent(interp, "SHOP_ITEM", itemSup))).toBe(true);
    expect(noCost(await C.listContent(interp, "SHOP_ITEM", {}))).toBe(true);
    const { getPublicContent, listPublicContent } = await import("@/server/content/public");
    expect(noCost(await getPublicContent("SHOP_ITEM", itemSup, "zh-CN"))).toBe(true);
    expect(noCost(await getPublicContent("SHOP_ITEM", itemSup, "ko"))).toBe(true);
    if (typeof listPublicContent === "function") expect(noCost(await (listPublicContent as (...a: unknown[]) => Promise<unknown>)("SHOP_ITEM", new URLSearchParams("lang=zh-CN")))).toBe(true);
  });

  let o1 = "", o2 = "", o3 = "", o4 = "", o5 = "", o6 = "", o7 = "", oSeller = "";

  it("order freezes source / supplier / unit cost; later item edits do not change it; DB refuses edits", async () => {
    const a = await order(itemSup);
    o1 = a.id;
    expect(a.purchase).toMatchObject({ source: "SUPPLIER", shopSupplierId: supA, supplierName: "예시 공급상사", unitCost: 60_000, costTotal: 60_000, flag: null, margin: { amount: 40_000, bp: 4000, estimate: true } });
    await C.updateContent(admin, "SHOP_ITEM", itemSup, { unitCost: 70_000 }, "ip");
    expect((await O.adminOrderView(db, o1)).purchase).toMatchObject({ unitCost: 60_000 });
    expect(await code(db.order.update({ where: { id: o1 }, data: { unitCost: BigInt(1) } }))).toBe("IMMUTABLE_SNAPSHOT");
    expect(await code(db.order.update({ where: { id: o1 }, data: { shopSupplierId: supB } }))).toBe("IMMUTABLE_SNAPSHOT");
    await C.updateContent(admin, "SHOP_ITEM", itemSup, { unitCost: 60_000 }, "ip");
    // customer's own order list: no cost
    const { myOrders } = await import("@/server/commerce/me");
    expect(noCost(await myOrders(db, customer as never, { lang: "zh-CN" }))).toBe(true);
    // legacy item without cost: order records cost null and warns
    const l = await O.createOrder(db, admin as never, { kind: "SHOP", itemId: itemLegacy, userId: customer.id });
    o5 = l.order.id;
    expect(l.warnings).toEqual(["PURCHASE_COST_MISSING"]);
    expect(l.order.purchase).toMatchObject({ source: null, unitCost: null, flag: "SOURCE_MISSING", margin: null });
    // seller item: no purchase block at all
    const s = await order(itemSeller);
    oSeller = s.id;
    expect(s.purchase).toBeNull();
  });

  it("fulfilment → supplier payable (cost × qty) in the settlement month; before receipt nothing; same-day unopened return reverses", async () => {
    await pay(o1, "2026-06-10T10:00:00+09:00", 100_000);
    await fulfil(o1, "2026-06-12T10:00:00+09:00");
    const v1 = await O.adminOrderView(db, o1);
    expect(v1.purchase?.costRows).toEqual([expect.objectContaining({ kind: "ORIGINAL", qty: 1, unitCost: 60_000, amount: 60_000, month: "2026-06", shopSupplierId: supA })]);
    expect(v1.purchase?.margin).toEqual({ amount: 40_000, bp: 4000, estimate: false });

    // cancelled before receipt (full refund): nothing payable, ever
    o2 = (await order(itemSup)).id;
    await pay(o2, "2026-06-13T10:00:00+09:00", 100_000);
    await O.cancelOrder(db, admin as never, o2, { reason: "고객 변심 (수령 전)", requestedAt: "2026-06-14T10:00:00+09:00", refund: { method: "TRANSFER", refundedAt: "2026-06-14T11:00:00+09:00" } });
    expect(await db.orderPurchaseCost.count({ where: { orderId: o2 } })).toBe(0);
    expect((await O.adminOrderView(db, o2)).purchase?.margin).toEqual({ amount: 0, bp: null, estimate: false });

    // received, returned unopened the same day → negative adjustment in the refund month
    o3 = (await order(itemSup)).id;
    await pay(o3, "2026-06-20T10:00:00+09:00", 100_000);
    await fulfil(o3, "2026-06-20T12:00:00+09:00");
    await O.cancelOrder(db, admin as never, o3, { reason: "당일 미개봉 반품", requestedAt: "2026-06-20T18:00:00+09:00", unopened: true, refund: { method: "TRANSFER", refundedAt: "2026-06-20T19:00:00+09:00" } });
    const rows3 = (await O.adminOrderView(db, o3)).purchase?.costRows;
    expect(rows3?.map((r) => [r.kind, r.qty, r.amount, r.month])).toEqual([["ORIGINAL", 1, 60_000, "2026-06"], ["ADJUSTMENT", -1, -60_000, "2026-06"]]);
    expect(await code(db.orderPurchaseCost.deleteMany({ where: { orderId: o3 } }))).toBe("IMMUTABLE_COST");

    // ADMIN override partial refund after receipt, item kept by the customer → payable unchanged
    o4 = (await order(itemSup)).id;
    await pay(o4, "2026-06-21T10:00:00+09:00", 100_000);
    await fulfil(o4, "2026-06-22T10:00:00+09:00");
    await O.cancelOrder(db, admin as never, o4, { reason: "하자 보상", requestedAt: "2026-06-25T10:00:00+09:00", override: { refundAmount: 20_000, reason: "흠집 보상 (반품 없음)" }, restock: false, refund: { method: "TRANSFER", refundedAt: "2026-06-25T11:00:00+09:00" } });
    const v4 = await O.adminOrderView(db, o4);
    expect(v4.purchase?.costRows.map((r) => r.amount)).toEqual([60_000]);
    expect(v4.purchase?.margin?.amount).toBe(20_000); // 80,000 kept − 60,000 cost

    // own stock: cost recognised, nothing payable (no supplier)
    o6 = (await order(itemOwn)).id;
    await pay(o6, "2026-06-23T10:00:00+09:00", 30_000);
    await fulfil(o6, "2026-06-24T10:00:00+09:00");
    expect((await O.adminOrderView(db, o6)).purchase).toMatchObject({ source: "OWN_STOCK", costRows: [expect.objectContaining({ amount: 35_000, shopSupplierId: null })], margin: { amount: -5_000, bp: -1666 } });

    // legacy (no cost) and seller orders: no cost rows
    await pay(o5, "2026-06-26T10:00:00+09:00", 50_000);
    await fulfil(o5, "2026-06-26T12:00:00+09:00");
    await pay(oSeller, "2026-06-26T10:00:00+09:00", 120_000);
    await fulfil(oSeller, "2026-06-27T12:00:00+09:00");
    expect(await db.orderPurchaseCost.count({ where: { orderId: { in: [o5, oSeller] } } })).toBe(0);

    // received on the last day of the month (returned later, after the month is closed — next test)
    o7 = (await order(itemSup)).id;
    await pay(o7, "2026-06-30T10:00:00+09:00", 100_000);
    await fulfil(o7, "2026-06-30T12:00:00+09:00");
  });

  it("monthly closing: supplier statement next to seller statements; revenue = seller fees + platform margins; pay marking", async () => {
    const pre = await ST.commerceMonthOverview(db, { month: "2026-06" });
    expect(pre.supplierStatements).toEqual([
      expect.objectContaining({ shopSupplierId: supA, supplierName: "예시 공급상사", status: "PREVIEW", gross: 240_000, returns: 60_000, net: 180_000, payable: 180_000, orderCount: 4, returnCount: 1 }),
    ]);
    // seller statement unchanged: 120,000 − 12,000 − 1,200 VAT
    expect((pre.statements as { sellerId: string; net: number }[]).find((x) => x.sellerId === seller.id)?.net).toBe(106_800);
    // platform share: o1 100k + o3 0 + o4 80k + o7 100k + o6 30k = 310k; cost 60k·4 − 60k + 35k = 215k → margin 95k
    expect(pre.revenue).toMatchObject({ sellerItemFees: 12_000, platformItemShare: 310_000, purchaseCost: 215_000, platformItemMargin: 95_000, total: 107_000, costMissing: { orders: 1, platformShare: 50_000 } });

    const closed = await ST.closeCommerceMonth(db, admin as never, { month: "2026-06" });
    const st = closed.supplierStatements[0]!;
    expect(st).toMatchObject({ status: "CONFIRMED", payable: 180_000, dueDate: "2026-07-05" });
    // where to send: the supplier's account memo, digits masked but the last 4; full memo only via the PII-logged reveal
    expect(st.bankMemoMasked).toBe("예시은행 **0-000");
    const PB = await import("@/server/settlement/payee-bank");
    expect(await PB.revealPayeeBank(db, admin as never, { shopSupplierId: supA }, "ip")).toMatchObject({ registered: true, memo: "예시은행 000-000" });
    expect(await db.piiAccessLog.count({ where: { targetType: "shop_supplier", targetId: supA, purpose: "settlement.payee_bank" } })).toBe(1);
    expect(await code(PB.revealPayeeBank(db, seller as never, { shopSupplierId: supA }))).toBe("FORBIDDEN");
    expect((closed.statements as { sellerId: string; status: string }[]).find((x) => x.sellerId === seller.id)?.status).toBe("CONFIRMED");
    expect(await db.orderPurchaseCost.count({ where: { statementId: st.id } })).toBe(5); // own-stock row is in no statement
    expect(await db.orderPurchaseCost.count({ where: { orderId: o6, statementId: null } })).toBe(1);

    expect(await code(ST.paySupplierStatement(db, seller as never, st.id!, { paidAt: "2026-07-03T10:00:00+09:00", bankRef: "x" }))).toBe("FORBIDDEN");
    expect(await code(ST.paySupplierStatement(db, admin as never, st.id!, { paidAt: "2026-07-03T10:00:00+09:00", bankRef: "" }))).toBe("ZOD");
    const paid = await ST.paySupplierStatement(db, admin as never, st.id!, { paidAt: "2026-07-03T10:00:00+09:00", bankRef: "이체-0001", memo: "6월 매입 대금" }, "ip");
    expect(paid).toMatchObject({ status: "PAID", bankRef: "이체-0001", memo: "6월 매입 대금" });
    expect(await code(ST.paySupplierStatement(db, admin as never, st.id!, { paidAt: "2026-07-03T10:00:00+09:00", bankRef: "again" }))).toBe("PAYOUT_ALREADY_PAID");
    expect(await code(db.shopSupplierStatement.update({ where: { id: st.id! }, data: { payableAmount: BigInt(1) } }))).toBe("PAYOUT_LOCKED");
    expect(await code(db.orderPurchaseCost.updateMany({ where: { statementId: st.id! }, data: { statementId: null } }))).toBe("PAYOUT_LOCKED");
    expect(await db.auditLog.count({ where: { action: "shop_supplier_statement.pay", targetId: st.id! } })).toBe(1);

    // reopen keeps the PAID statement (its rows stay in it)
    const re = await ST.closeCommerceMonth(db, admin as never, { month: "2026-06", reopen: true });
    expect(re.supplierStatements.map((x) => [x.status, x.payable])).toEqual([["PAID", 180_000]]);
  });

  it("return after the month was closed → reversal in the next open month → negative statement carried", async () => {
    // same-day unopened return of o7 (received 06-30), processed after 2026-06 is closed
    await O.cancelOrder(db, admin as never, o7, { reason: "당일 미개봉 반품", requestedAt: "2026-06-30T20:00:00+09:00", unopened: true, refund: { method: "TRANSFER", refundedAt: "2026-06-30T21:00:00+09:00" } });
    const rows = (await O.adminOrderView(db, o7)).purchase?.costRows;
    expect(rows?.map((r) => [r.kind, r.amount, r.month])).toEqual([["ORIGINAL", 60_000, "2026-06"], ["ADJUSTMENT", -60_000, "2026-07"]]);
    const jul = await ST.closeCommerceMonth(db, admin as never, { month: "2026-07" });
    expect(jul.supplierStatements).toEqual([expect.objectContaining({ shopSupplierId: supA, status: "CARRIED", gross: 0, returns: 60_000, payable: -60_000, returnCount: 1 })]);
    expect(jul.revenue).toMatchObject({ purchaseCost: -60_000 });
    expect(await code(ST.paySupplierStatement(db, admin as never, jul.supplierStatements[0]!.id!, { paidAt: "2026-08-03T10:00:00+09:00", bankRef: "x" }))).toBe("STATEMENT_NOT_PAYABLE");
    // supplier list: unsettled 0 (everything is in statements)
    expect((await SUP.listSuppliers(db, admin)).items.find((x) => x.id === supA)).toMatchObject({ unsettled: 0, items: 1, approvedItems: 1 });
  });

  it("직접 판매자 overview: items, platform fee of their items, monthly sales", async () => {
    const r = await SUP.listSellers(db, admin, new Date("2026-06-28T00:00:00Z"));
    const s = r.items.find((x) => x.id === seller.id)!;
    expect(s.items).toBeGreaterThanOrEqual(1);
    const today = (await SUP.listSellers(db, admin)).items.find((x) => x.id === seller.id)!; // splits start at creation (today)
    expect(today.fees).toEqual(expect.arrayContaining([expect.objectContaining({ text: "플랫폼 10% + 부가세" })]));
    expect(s).toMatchObject({ monthOrders: 1, monthSales: 120_000 });
    expect(JSON.stringify(r)).not.toContain("seller1@m15.local");
  });

  it("summary (month): platform revenue with purchase cost; seller statement figures unchanged", async () => {
    const sum = await ST.commerceSummary(db, admin as never, { groupBy: "month", from: "2026-06", to: "2026-07" });
    const jun = sum.rows.find((x) => x.key === "2026-06")!;
    expect(jun.revenue).toMatchObject({ sellerItemFees: 12_000, purchaseCost: 215_000, platformItemMargin: 95_000 });
    const jul = sum.rows.find((x) => x.key === "2026-07")!;
    expect(jul.revenue).toMatchObject({ purchaseCost: -60_000, platformItemShare: -100_000, platformItemMargin: -40_000 });
  });
  it("직접 판매자 정산 계좌 (2026-12-12): ADMIN enters it (audited, PII-logged), list masked, seller sees it masked only", async () => {
    for (const a of [seller, agency, interp, store]) {
      expect(await code(SUP.getSellerAccount(db, a, seller.id))).toBe("FORBIDDEN");
      expect(await code(SUP.putSellerAccount(db, a, seller.id, { bankName: "농협", bankAccount: "1", accountHolder: "x", bizRegNo: "" }))).toBe("FORBIDDEN");
    }
    expect(await code(SUP.getSellerAccount(db, admin, agency.id))).toBe("NOT_FOUND"); // not a SELLER account
    const empty = await SUP.getSellerAccount(db, admin, seller.id);
    expect(empty).toMatchObject({ bankName: "", bankAccount: "", updatedAt: null });
    expect((await SUP.listSellers(db, admin)).items.find((x) => x.id === seller.id)!.account).toBeNull();
    // validation: digits only; bank + holder required with a number
    expect(await code(SUP.putSellerAccount(db, admin, seller.id, { bankName: "농협", bankAccount: "12a", accountHolder: "김", bizRegNo: "" }))).toBe("ZOD");
    expect(await code(SUP.putSellerAccount(db, admin, seller.id, { bankName: "", bankAccount: "123-45", accountHolder: "", bizRegNo: "" }))).toBe("ZOD");
    const v = { bankName: "시험은행", bankAccount: "100-2000-3456", accountHolder: "시험 판매자", bizRegNo: "" };
    const saved = await SUP.putSellerAccount(db, admin, seller.id, v);
    expect(saved).toMatchObject(v);
    await SUP.putSellerAccount(db, admin, seller.id, v); // unchanged → no second audit row
    expect(await db.auditLog.count({ where: { action: "seller_account.update", targetId: seller.id } })).toBe(1);
    await SUP.putSellerAccount(db, admin, seller.id, { ...v, bankAccount: "100-2000-9999" });
    const logs = await db.auditLog.findMany({ where: { action: "seller_account.update", targetId: seller.id } });
    expect(logs).toHaveLength(2);
    expect(logs.find((l) => l.before !== null)!.before).toMatchObject({ bankAccount: "100-2000-3456" });
    expect(await db.piiAccessLog.count({ where: { targetType: "seller_account", targetId: seller.id } })).toBeGreaterThan(0);
    const row = (await SUP.listSellers(db, admin)).items.find((x) => x.id === seller.id)!;
    expect(row.account).toEqual({ bankName: "시험은행", bankAccountMasked: "*******9999" });
    expect(JSON.stringify(row)).not.toContain("1002000");
    const OWN = await import("@/server/commerce/own");
    const own = await OWN.supplierOwnSettlement(db, seller, {});
    expect("payoutAccount" in own && own.payoutAccount).toEqual({ bankName: "시험은행", bankAccountMasked: "*******9999", accountHolder: "시험 판매자" });
    expect(JSON.stringify(own)).not.toContain("1002000");
    const ag = await OWN.supplierOwnSettlement(db, agency, {});
    expect("payoutAccount" in ag && ag.payoutAccount).toBeNull();
  });
  it("판매자 등록 (2026-12-13): login account + settlement account in one step; validated first; ADMIN only", async () => {
    const body = { name: "시험 등록 판매자", email: "reg-seller@m15.local", password: "Shop-pass-2026", phone: "010-1234-5678", account: { bankName: "시험은행", bankAccount: "300-400-5000", accountHolder: "시험 등록 판매자", bizRegNo: "" } };
    for (const a of [seller, agency, interp, store]) expect(await code(SUP.registerSeller(db, a, body))).toBe("FORBIDDEN");
    // bad account → nothing created
    expect(await code(SUP.registerSeller(db, admin, { ...body, account: { ...body.account, accountHolder: "" } }))).toBe("ZOD");
    expect(await db.user.count({ where: { email: "reg-seller@m15.local" } })).toBe(0);
    // weak password → refused, nothing created
    expect(await code(SUP.registerSeller(db, admin, { ...body, password: "short" }))).not.toBeNull();
    expect(await db.user.count({ where: { email: "reg-seller@m15.local" } })).toBe(0);
    const r = await SUP.registerSeller(db, admin, body);
    expect(r).toMatchObject({ name: "시험 등록 판매자", email: "reg-seller@m15.local", phone: "010-1234-5678", status: "ACTIVE", mustChangePassword: true, bankAccount: "300-400-5000" });
    const u = await db.user.findUniqueOrThrow({ where: { id: r.userId } });
    expect(u.role).toBe("SELLER");
    expect(await db.auditLog.count({ where: { action: "user.create", targetId: u.id } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "seller_account.update", targetId: u.id } })).toBe(1);
    const row = (await SUP.listSellers(db, admin)).items.find((x) => x.id === u.id)!;
    expect(row.account).toEqual({ bankName: "시험은행", bankAccountMasked: "******5000" });
    expect(await code(SUP.registerSeller(db, admin, body))).toBe("EMAIL_TAKEN");
    // without an account: account stays empty (미등록)
    const r2 = await SUP.registerSeller(db, admin, { name: "계좌 없는 판매자", email: "reg-seller2@m15.local", password: "Shop-pass-2026" });
    expect((await SUP.listSellers(db, admin)).items.find((x) => x.id === r2.userId)!.account).toBeNull();
  });
});
