/**
 * W4 commerce — DB flow: orders from inquiries, manual payment confirmation, stock, refund rules (shop / travel),
 * re-split deltas, monthly supplier statements + payouts (carry-over, reopen, paid lock), supplier own views,
 * QR store aggregation (ADMIN only), partner ad invoices, customer mypage + favorites.
 * THROWAWAY database only (`prisma migrate deploy` + `prisma db seed`); skipped unless M15_TEST_DATABASE_URL is set.
 * Uses past months 2026-08 … 2026-10 for payments / closings (+ 2026-11 … 2027-01 with an explicit `now` for the
 * fulfilment-month basis, owner decision 2026-12-05: settlement month = KST month of fulfilment, not of payment).
 */
import { NextRequest } from "next/server";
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
    if (e instanceof Error) return /(IMMUTABLE_\w+|PAYOUT_LOCKED|APPEND_ONLY|INVOICE_EXISTS): /.exec(e.message)?.[1] ?? e.constructor.name + ":" + e.message.slice(0, 300);
    throw e;
  }
}
let seq = 0;
/** travel orders of agency products are refused since 2026-12-09 (agency collects); these tests cover legacy / repair data */
const LEGACY = { legacyTravel: true };

d("W4 commerce (DB)", () => {
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let O: typeof import("@/server/commerce/orders");
  let ST: typeof import("@/server/commerce/settlement");
  let OWN: typeof import("@/server/commerce/own");
  let ME: typeof import("@/server/commerce/me");
  let PI: typeof import("@/server/commerce/partner-invoices");
  let P: typeof import("@/server/settlement/payouts");
  let stats: typeof import("@/server/stores/stats");
  let admin: Actor, seller1: Actor, seller2: Actor, agency: Actor, store1: Actor, customer: Actor, customer2: Actor, advertiser: Actor;
  const SELLER_ITEM = "w4c_seller_item";
  const FIXED_ITEM = "w4c_fixed_item";
  const BASIS_ITEM = "w4c_basis_item";

  async function inquiry(kind: "SHOP" | "TOUR", targetType: string, targetId: string, extra: Record<string, unknown> = {}) {
    const id = `w4c_inq_${++seq}`;
    await db.inquiry.create({
      data: { id, kind, targetType, targetId, userId: customer.id, wechatId: "demo_wechat_01", name: "小王(dev)", lang: "zh_CN", status: "NEW", storeId: "seed_store_1", attributionMethod: "AUTO_SINGLE", consentAt: new Date(), consentVersion: "v", ...extra } as never,
    });
    return id;
  }
  async function sellerItem(id: string, price: number, stock: number) {
    await db.shopItem.create({ data: { id, cat: "living", cond: "USED", price: BigInt(price), sellerType: "SELLER", sellerId: seller1.id, stock, status: "approved", createdBy: seller1.id } });
    await db.contentI18n.createMany({
      data: [
        { ownerType: "SHOP_ITEM", ownerId: id, lang: "ko", title: `판매자 상품 ${id}`, desc: "", tags: [], reviewStatus: "draft" },
        { ownerType: "SHOP_ITEM", ownerId: id, lang: "zh_CN", title: `卖家商品 ${id}`, desc: "", tags: [], reviewStatus: "published" },
      ] as never,
    });
    const { initProductFeeSplitFromTemplate } = await import("@/server/settlement/product-fee-splits");
    await db.$transaction((tx) => initProductFeeSplitFromTemplate(tx, "SHOP_ITEM", id, admin as never));
  }
  const pay = (id: string, paidAt: string, amount: number, method = "TRANSFER") => O.confirmPayment(db, admin as never, id, { method, amount, paidAt, reference: "bank-1" });
  const lineOf = (o: { lines: { partyCode: string; amount: number; vatAmount: number }[] }) => Object.fromEntries(o.lines.map((l) => [l.partyCode, [l.amount, l.vatAmount]]));

  beforeAll(async () => {
    db = (await import("@/server/db")).getDb();
    O = await import("@/server/commerce/orders");
    ST = await import("@/server/commerce/settlement");
    OWN = await import("@/server/commerce/own");
    ME = await import("@/server/commerce/me");
    PI = await import("@/server/commerce/partner-invoices");
    P = await import("@/server/settlement/payouts");
    stats = await import("@/server/stores/stats");
    const u = async (where: { email?: string; wechatId?: string }) => {
      const x = await db.user.findFirstOrThrow({ where });
      return { id: x.id, role: x.role, officeId: x.officeId, storeId: x.storeId, agencyId: x.agencyId, partnerId: x.partnerId } as Actor;
    };
    admin = await u({ email: "admin@m15.local" });
    seller1 = await u({ email: "seller1@m15.local" });
    agency = await u({ email: "agency1@m15.local" });
    store1 = await u({ email: "store1@m15.local" });
    advertiser = await u({ email: "advertiser1@m15.local" });
    customer = await u({ wechatId: "demo_wechat_01" });
    const s2 = await db.user.create({ data: { role: "SELLER", email: "w4c-seller2@m15.local", name: "다른 판매자" } });
    seller2 = { id: s2.id, role: "SELLER" };
    const c2 = await db.user.create({ data: { role: "CUSTOMER", wechatId: "w4c_other_customer", nickname: "other" } });
    customer2 = { id: c2.id, role: "CUSTOMER" };
    await sellerItem(SELLER_ITEM, 120_000, 2);
    await sellerItem(FIXED_ITEM, 60_000, 5);
    await sellerItem(BASIS_ITEM, 50_000, 3);
    const { putProductSplit } = await import("@/server/settlement/product-fee-splits");
    await putProductSplit(db, admin as never, "SHOP_ITEM", FIXED_ITEM, { rows: [{ partyTypeId: "pt_platform", mode: "FIXED", amountWon: 50_000 }], reason: "정액 시험" });
    // fixture: amounts below are computed at a pinned 10% travel commission (the live default became 15% on
    // 2026-12-12 — migration travel_commission_15; w3-content-db checks the new template)
    const { putProductSplit: pinSplit } = await import("@/server/settlement/product-fee-splits");
    for (const id of ["seed_travel_1", "seed_travel_2"])
      await pinSplit(db, admin as never, "TRAVEL_PRODUCT", id, { rows: [{ partyTypeId: "pt_platform", mode: "PCT", valueBp: 1000 }, { partyTypeId: "pt_store", mode: "PCT", valueBp: 0 }], reason: "시험: 여행 수수료 10% 고정" });
  });
  afterAll(async () => {
    await db?.$disconnect();
  });

  // shared state between the ordered tests below
  let orderA = "", orderB = "", orderC = "", travel = "", orderN = "";

  it("migration data: refund settings, VAT flag on the platform party type, commerce rounding", async () => {
    const { getSetting } = await import("@/server/settings");
    expect(await getSetting(db, "refund.travel.tiers")).toEqual([{ minDaysBefore: 2, refundBp: 10000 }, { minDaysBefore: 1, refundBp: 5000 }, { minDaysBefore: 0, refundBp: 0 }]);
    expect(await getSetting(db, "refund.shop")).toEqual({ fullRefundSameDayUnopened: true, otherwise: "none", beforeReceipt: "full" });
    expect(await getSetting(db, "commerce.rounding")).toEqual({ mode: "FLOOR", unit: 1 });
    expect((await db.partyType.findMany({ where: { vatOnFee: true } })).map((p) => p.resolver)).toEqual(["PLATFORM"]);
  });

  it("create from a SHOP inquiry: attribution + customer from the inquiry, snapshots, ORIGINAL splits (no month until fulfilled)", async () => {
    const inq = await inquiry("SHOP", "shop_item", SELLER_ITEM);
    expect(await code(O.createOrder(db, admin as never, { inquiryId: inq, storeId: "seed_store_2" }))).toBe("ATTRIBUTION_FROM_INQUIRY");
    expect(await code(O.createOrder(db, admin as never, { inquiryId: inq, unitPrice: 100_000 }))).toBe("PRICE_NOTE_REQUIRED");
    expect(await code(O.createOrder(db, admin as never, { kind: "SHOP", itemId: "seed_shop_1" }))).toBe("ITEM_NOT_AVAILABLE"); // draft
    const r = await O.createOrder(db, admin as never, { inquiryId: inq });
    const o = r.order;
    orderA = o.id;
    expect(o.orderNo).toMatch(/^O-\d{5,}$/);
    expect(o).toMatchObject({ kind: "SHOP", category: "LIVING", status: "PENDING_PAYMENT", amount: 120_000, sellerType: "SELLER", sellerId: seller1.id, storeId: "seed_store_1", userId: customer.id, inquiryId: inq, itemTitle: `판매자 상품 ${SELLER_ITEM}` });
    expect(lineOf(o)).toEqual({ PLATFORM: [12_000, 1_200], STORE: [0, 0], SUPPLIER: [106_800, 0] });
    expect(o.splits.find((s) => s.partyCode === "STORE")).toMatchObject({ accountKind: "STORE", accountId: "seed_store_1" });
    expect(o.splits.every((s) => s.month === null && s.kind === "ORIGINAL")).toBe(true);
    expect(o.refundPolicy).toMatchObject({ kind: "SHOP", settingKey: "refund.shop", settingId: "set_refund_shop_1" });
    expect(o.feeSplit).toMatchObject({ vatBp: 1000, rounding: { mode: "FLOOR", unit: 1 } });
    // snapshots / priced line are frozen
    expect(await code(db.order.update({ where: { id: orderA }, data: { amount: BigInt(1) } }))).toBe("IMMUTABLE_SNAPSHOT");
    expect(await code(db.order.update({ where: { id: orderA }, data: { refundPolicySnapshot: {} } }))).toBe("IMMUTABLE_SNAPSHOT");
  });

  it("payment confirmation: amount must match, stock taken (sold out at 0), out of stock at confirm → 409", async () => {
    expect(await code(pay(orderA, "2026-08-10T10:00:00+09:00", 119_999))).toBe("PAID_AMOUNT_MISMATCH");
    expect(await code(pay(orderA, new Date(Date.now() + 3_600_000).toISOString(), 120_000))).toBe("PAID_AT_IN_FUTURE");
    const a = await pay(orderA, "2026-08-10T10:00:00+09:00", 120_000);
    // paid ≠ settled: no settlement month until fulfilment (owner decision 2026-12-05)
    expect(a).toMatchObject({ status: "PAID", settleMonth: null, stockDeducted: 1, payment: { method: "TRANSFER", amount: 120_000, reference: "bank-1" } });
    expect(a.splits.every((s) => s.month === null)).toBe(true);
    // DB guard: a month cannot be put on the rows of an unfulfilled order
    await expect(db.orderSplit.updateMany({ where: { orderId: orderA }, data: { month: "2026-08" } })).rejects.toThrow(/SETTLE_BEFORE_FULFIL/);
    expect((await db.shopItem.findUniqueOrThrow({ where: { id: SELLER_ITEM } })).stock).toBe(1);
    expect(await code(pay(orderA, "2026-08-10T10:00:00+09:00", 120_000))).toBe("ORDER_NOT_PENDING_PAYMENT");
    // two pending orders for the last unit: the second confirmation fails
    orderB = (await O.createOrder(db, admin as never, { inquiryId: await inquiry("SHOP", "shop_item", SELLER_ITEM) })).order.id;
    orderC = (await O.createOrder(db, admin as never, { kind: "SHOP", itemId: SELLER_ITEM, userId: customer2.id })).order.id;
    // no QR store: the store row (template 0%) has no payee → kept by the platform (fee rule rule frozen in the snapshot)
    const oc = await db.order.findUniqueOrThrow({ where: { id: orderC }, include: { splits: { include: { partyType: { select: { resolver: true } } } } } });
    expect((oc.feeSplitSnapshot as { unresolvedShareTo?: string }).unresolvedShareTo).toBe("REMAINDER_PARTY");
    expect(oc.splits.filter((x) => x.partyType.resolver === "ATTRIBUTED_STORE").map((x) => [x.accountId, x.note])).toEqual([[null, "UNRESOLVED_TO_PLATFORM"]]);
    expect(oc.splits.filter((x) => x.partyType.resolver !== "ATTRIBUTED_STORE").every((x) => x.note === null)).toBe(true);
    await pay(orderB, "2026-10-05T10:00:00+09:00", 120_000);
    expect((await db.shopItem.findUniqueOrThrow({ where: { id: SELLER_ITEM } })).stock).toBe(0);
    expect(await code(pay(orderC, "2026-10-05T11:00:00+09:00", 120_000))).toBe("OUT_OF_STOCK");
    expect(await code(O.createOrder(db, admin as never, { kind: "SHOP", itemId: SELLER_ITEM }))).toBe("OUT_OF_STOCK");
    const c = await O.cancelOrder(db, admin as never, orderC, { reason: "재고 없음" });
    expect(c.order).toMatchObject({ status: "CANCELLED", refundAmount: 0, payment: null });
    expect(c.refundId).toBeNull();
  });

  it("shop refund: before receipt = full refund + stock back; same KST day unopened only; opened / next day → override only", async () => {
    // before receipt (platform item x5, stock 1)
    const d1 = (await O.createOrder(db, admin as never, { kind: "SHOP", itemId: "seed_shop_x5" })).order.id;
    await pay(d1, "2026-10-01T10:00:00+09:00", 18_000);
    expect((await db.shopItem.findUniqueOrThrow({ where: { id: "seed_shop_x5" } })).stock).toBe(0);
    const q1 = await O.refundQuote(db, d1, { requestedAt: "2026-10-02T09:00:00+09:00" });
    expect(q1).toMatchObject({ ruleCode: "SHOP_BEFORE_RECEIPT", refundAmount: 18_000, retainedAfter: 0, cancellable: true });
    expect(await code(O.cancelOrder(db, admin as never, d1, { reason: "단순 변심", requestedAt: "2026-10-02T09:00:00+09:00" }))).toBe("REFUND_METHOD_REQUIRED");
    const c1 = await O.cancelOrder(db, admin as never, d1, { reason: "단순 변심", requestedAt: "2026-10-02T09:00:00+09:00", refund: { method: "WECHAT", refundedAt: "2026-10-02T10:00:00+09:00" } });
    expect(c1.order).toMatchObject({ status: "REFUNDED", refundAmount: 18_000, retainedAmount: 0, stockDeducted: 0 });
    expect(c1.order.lines.every((l) => l.amount === 0 && l.vatAmount === 0)).toBe(true);
    // refunded in full before fulfilment → never in a statement: no month on any row
    expect(c1.order.settleMonth).toBeNull();
    expect(c1.order.splits.every((s) => s.month === null)).toBe(true);
    expect((await db.shopItem.findUniqueOrThrow({ where: { id: "seed_shop_x5" } })).stock).toBe(1);
    expect(await code(O.cancelOrder(db, admin as never, d1, { reason: "again" }))).toBe("ORDER_ALREADY_CANCELLED");

    // after receipt (x4, received 2026-10-10 10:00 KST)
    const e = (await O.createOrder(db, admin as never, { kind: "SHOP", itemId: "seed_shop_x4" })).order.id;
    await pay(e, "2026-10-10T09:00:00+09:00", 25_000);
    await O.fulfilOrder(db, admin as never, e, { fulfilledAt: "2026-10-10T10:00:00+09:00" });
    const sameDay = "2026-10-10T23:59:59+09:00";
    const nextDay = "2026-10-11T00:00:00+09:00";
    expect(await O.refundQuote(db, e, { requestedAt: sameDay })).toMatchObject({ unopenedRequired: true });
    expect(await code(O.cancelOrder(db, admin as never, e, { reason: "x", requestedAt: sameDay }))).toBe("UNOPENED_REQUIRED");
    expect(await code(O.cancelOrder(db, admin as never, e, { reason: "x", requestedAt: sameDay, unopened: false }))).toBe("NOT_CANCELLABLE");
    expect(await code(O.cancelOrder(db, admin as never, e, { reason: "x", requestedAt: nextDay, unopened: true }))).toBe("NOT_CANCELLABLE");
    expect(await O.refundQuote(db, e, { requestedAt: nextDay, unopened: true })).toMatchObject({ cancellable: false, ruleCode: "SHOP_NOT_REFUNDABLE", refundAmount: 0 });
    const ok = await O.cancelOrder(db, admin as never, e, { reason: "미개봉 반품", requestedAt: sameDay, unopened: true, refund: { method: "CASH", refundedAt: sameDay } });
    expect(ok.order).toMatchObject({ status: "REFUNDED", refundAmount: 25_000, settleMonth: "2026-10" });
    // received → ORIGINAL rows in the receipt month; the refund after receipt is an adjustment in its own month
    expect(ok.order.splits.map((s) => [s.kind, s.month])).toEqual(ok.order.splits.map((s) => [s.kind, "2026-10"]));
    expect(ok.order.refunds[0]).toMatchObject({ ruleCode: "SHOP_SAME_DAY_UNOPENED", unopened: true, restockedQty: 1, method: "CASH" });
    expect((ok.order.refunds[0]!.ruleDetail as { policy: { settingId: string } }).policy.settingId).toBe("set_refund_shop_1");
    expect((await db.shopItem.findUniqueOrThrow({ where: { id: "seed_shop_x4" } })).stock).toBe(1);
    // refund rows are append-only
    expect(await code(db.orderRefund.update({ where: { id: ok.refundId! }, data: { amount: BigInt(1) } }))).toBe("APPEND_ONLY");
  });

  it("travel: tiers by KST days before the service date; 50% refund re-split exactly; same day 0% (cancelled, all retained)", async () => {
    const inq = await inquiry("TOUR", "travel_product", "seed_travel_1", { details: { date: "2026-09-20" }, people: 2 });
    expect(await code(O.createOrder(db, admin as never, { inquiryId: inq, qty: 2 }))).toBe("TRAVEL_AGENCY_COLLECTS"); // owner decision 2026-12-09
    expect(await code(O.createOrder(db, admin as never, { inquiryId: inq, qty: 1 }, undefined, undefined, LEGACY))).toBe("QTY_BELOW_MIN");
    const t = (await O.createOrder(db, admin as never, { inquiryId: inq, qty: 2 }, undefined, undefined, LEGACY)).order;
    travel = t.id;
    expect(t).toMatchObject({ kind: "TRAVEL", category: "TRAVEL", serviceDate: "2026-09-20", amount: 178_000, sellerType: "AGENCY", sellerId: "seed_agency_1" });
    expect(t.refundPolicy).toMatchObject({ kind: "TRAVEL", settingId: "set_refund_travel_tiers_1" });
    await pay(travel, "2026-09-01T10:00:00+09:00", 178_000);
    expect(await O.refundQuote(db, travel, { requestedAt: "2026-09-18T23:59:59+09:00" })).toMatchObject({ refundBp: 10000, refundAmount: 178_000 });
    expect(await O.refundQuote(db, travel, { requestedAt: "2026-09-19T23:59:59+09:00" })).toMatchObject({ refundBp: 5000, refundAmount: 89_000, evaluation: { daysBefore: 1 } });
    expect(await O.refundQuote(db, travel, { requestedAt: "2026-09-20T00:00:00+09:00" })).toMatchObject({ refundBp: 0, refundAmount: 0, cancellable: true, evaluation: { daysBefore: 0 } });
    const c = await O.cancelOrder(db, admin as never, travel, { reason: "고객 사정", requestedAt: "2026-09-19T23:59:59+09:00", refund: { method: "ALIPAY", refundedAt: "2026-09-20T09:00:00+09:00" } });
    expect(c.order).toMatchObject({ status: "PARTIALLY_REFUNDED", refundAmount: 89_000, retainedAmount: 89_000 });
    expect(lineOf(c.order)).toEqual({ PLATFORM: [8_900, 890], STORE: [0, 0], SUPPLIER: [79_210, 0] });
    const adj = c.order.splits.filter((s) => s.kind === "ADJUSTMENT");
    expect(adj.map((s) => [s.partyCode, s.amount, s.vatAmount, s.month])).toEqual([["PLATFORM", -8_900, -890, "2026-09"], ["SUPPLIER", -79_210, 0, "2026-09"]]);
    expect(adj.reduce((a, s) => a + s.amount + s.vatAmount, 0)).toBe(-89_000);
    // cancelled before the service with money retained → the order ends: ORIGINAL rows settle in the cancellation month
    expect(c.order.settleMonth).toBe("2026-09");
    expect(c.order.splits.every((s) => s.month === "2026-09")).toBe(true);

    // same-day cancellation: allowed, nothing refunded → CANCELLED, full amount stays as sales
    const t2 = (await O.createOrder(db, admin as never, { kind: "TRAVEL", itemId: "seed_travel_1", qty: 2, serviceDate: "2026-09-25" }, undefined, undefined, LEGACY)).order.id;
    await pay(t2, "2026-09-02T10:00:00+09:00", 178_000);
    const c2 = await O.cancelOrder(db, admin as never, t2, { reason: "당일 취소", requestedAt: "2026-09-25T08:00:00+09:00" });
    expect(c2.order).toMatchObject({ status: "CANCELLED", refundAmount: 0, retainedAmount: 178_000 });
    expect(c2.order.splits.filter((s) => s.kind === "ADJUSTMENT")).toEqual([]);
    expect(c2.order.splits.every((s) => s.month === "2026-09")).toBe(true); // month of the cancellation request (nothing refunded)
    // after the service date: override only
    const t3 = (await O.createOrder(db, admin as never, { kind: "TRAVEL", itemId: "seed_travel_1", qty: 2, serviceDate: "2026-09-26" }, undefined, undefined, LEGACY)).order.id;
    await pay(t3, "2026-09-03T10:00:00+09:00", 178_000);
    expect(await code(O.cancelOrder(db, admin as never, t3, { reason: "노쇼", requestedAt: "2026-09-27T09:00:00+09:00" }))).toBe("NOT_CANCELLABLE");
    expect(await O.refundQuote(db, t3, { requestedAt: "2026-09-27T09:00:00+09:00" })).toMatchObject({ cancellable: false, refundAmount: 0 });
    // override needs a reason (schema)
    expect(await code(O.cancelOrder(db, admin as never, t3, { reason: "노쇼", requestedAt: "2026-09-27T09:00:00+09:00", override: { refundAmount: 0, reason: " " } }))).not.toBeNull();
    expect((await O.adminOrderView(db, t3)).status).toBe("PAID");
    // no-show, no refund: the operator records the service as done → settles in the service month
    const f3 = await O.fulfilOrder(db, admin as never, t3, { fulfilledAt: "2026-09-26T18:00:00+09:00" });
    expect(f3).toMatchObject({ status: "FULFILLED", settleMonth: "2026-09" });
    expect(await code(O.fulfilOrder(db, admin as never, t3, {}))).toBe("ORDER_NOT_PAID");
  });

  it("FIXED fee capped at the retained amount on a partial (override) refund; sums stay exact", async () => {
    const o = (await O.createOrder(db, admin as never, { kind: "SHOP", itemId: FIXED_ITEM })).order;
    expect(lineOf(o)).toEqual({ PLATFORM: [50_000, 5_000], SUPPLIER: [5_000, 0] });
    await pay(o.id, "2026-09-05T10:00:00+09:00", 60_000);
    await O.fulfilOrder(db, admin as never, o.id, { fulfilledAt: "2026-09-05T12:00:00+09:00" });
    expect(await code(O.cancelOrder(db, admin as never, o.id, { reason: "하자", requestedAt: "2026-09-08T10:00:00+09:00" }))).toBe("NOT_CANCELLABLE");
    const c = await O.cancelOrder(db, admin as never, o.id, {
      reason: "하자 발견", requestedAt: "2026-09-08T10:00:00+09:00", override: { refundAmount: 30_000, reason: "운영자 판단: 하자 보상" }, refund: { method: "TRANSFER", refundedAt: "2026-09-08T11:00:00+09:00" },
    });
    expect(c.order).toMatchObject({ status: "PARTIALLY_REFUNDED", retainedAmount: 30_000, stockDeducted: 1 });
    expect(lineOf(c.order)).toEqual({ PLATFORM: [27_273, 2_727], SUPPLIER: [0, 0] });
    expect(c.order.refunds[0]).toMatchObject({ ruleCode: "ADMIN_OVERRIDE", overrideReason: "운영자 판단: 하자 보상", computedAmount: 0, amount: 30_000, restockedQty: 0 });
    const audit = await db.auditLog.findFirstOrThrow({ where: { targetId: o.id, action: "order.cancel.override" } });
    expect(audit.actorId).toBe(admin.id);
  });

  it("monthly supplier statements: close, pay, refund after the paid month → negative adjustment next month → CARRIED → absorbed", async () => {
    expect(await code(ST.closeCommerceMonth(db, admin as never, { month: "2099-01" }))).toBe("MONTH_NOT_ENDED");
    // order A (paid 08-10) is received 08-11 → August
    expect(await code(O.fulfilOrder(db, admin as never, orderA, { fulfilledAt: "2026-08-09T10:00:00+09:00" }))).toBe("FULFILLED_BEFORE_PAID");
    expect((await O.fulfilOrder(db, admin as never, orderA, { fulfilledAt: "2026-08-11T10:00:00+09:00" })).splits.every((s) => s.month === "2026-08")).toBe(true);
    const aug = await ST.closeCommerceMonth(db, admin as never, { month: "2026-08" });
    const sA = (aug.statements as { sellerId: string; gross: number; refunds: number; deductionTotal: number; net: number; payable: number; status: string; payout: { id: string; total: number; dueDate: string } | null }[]).find((s) => s.sellerId === seller1.id)!;
    expect(sA).toMatchObject({ gross: 120_000, refunds: 0, deductionTotal: 13_200, net: 106_800, payable: 106_800, status: "CONFIRMED" });
    expect(sA.payout).toMatchObject({ total: 106_800, dueDate: "2026-09-05" });
    // where to send: a seller without an entered settlement account → 계좌 미등록 (statement + payout)
    const sAb = (aug.statements as { sellerId: string; bank: { status: string }; payout: { bank: { status: string } } | null }[]).find((s) => s.sellerId === seller1.id)!;
    const hasAcc = !!(await db.sellerPayoutAccount.findUnique({ where: { userId: seller1.id } }))?.bankAccount;
    expect(sAb.bank.status).toBe(hasAcc ? "REGISTERED" : "MISSING");
    expect(sAb.payout!.bank.status).toBe(sAb.bank.status);
    expect(await code(ST.closeCommerceMonth(db, admin as never, { month: "2026-08" }))).toBe("MONTH_ALREADY_CLOSED");
    await P.payPayout(db, sA.payout!.id, { paidAt: "2026-09-04T10:00:00+09:00", bankRef: "KB-0904" }, admin as never);
    const stmt = await db.sellerSettlement.findFirstOrThrow({ where: { payoutId: sA.payout!.id } });
    expect(stmt.status).toBe("PAID");
    expect(await code(db.sellerSettlement.update({ where: { id: stmt.id }, data: { netAmount: BigInt(1) } }))).toBe("PAYOUT_LOCKED");
    const paidRow = await db.orderSplit.findFirstOrThrow({ where: { payoutId: sA.payout!.id } });
    expect(await code(db.orderSplit.update({ where: { id: paidRow.id }, data: { payoutId: null } }))).toBe("PAYOUT_LOCKED");
    expect(await code(db.orderSplit.update({ where: { id: paidRow.id }, data: { amount: BigInt(1) } }))).toBe("IMMUTABLE_SPLIT");

    // refund after fulfilment, dated in the closed month → negative adjustment in the next open month (2026-09)
    const r = await O.cancelOrder(db, admin as never, orderA, {
      reason: "부분 하자", requestedAt: "2026-08-20T10:00:00+09:00", override: { refundAmount: 20_000, reason: "운영자 보상" }, refund: { method: "TRANSFER", refundedAt: "2026-08-20T11:00:00+09:00" },
    });
    const adj = r.order.splits.filter((s) => s.kind === "ADJUSTMENT");
    expect(adj.map((s) => [s.partyCode, s.amount, s.vatAmount, s.month])).toEqual([["PLATFORM", -2_000, -200, "2026-09"], ["SUPPLIER", -17_800, 0, "2026-09"]]);
    expect((await db.payout.findUniqueOrThrow({ where: { id: sA.payout!.id } })).total).toBe(BigInt(106_800)); // paid record untouched

    const sep = await ST.closeCommerceMonth(db, admin as never, { month: "2026-09" });
    type St = { id: string; sellerType: string; sellerId: string; gross: number; refunds: number; deductionTotal: number; net: number; carryIn: number; payable: number; status: string; carriedIntoId: string | null; payout: { id: string; total: number; dueDate: string } | null };
    const st9 = sep.statements as St[];
    // seller1, Sept: FIXED item (paid 60,000, override refund 30,000) + order A adjustment (refund 20,000)
    const s9 = st9.find((x) => x.sellerId === seller1.id)!;
    expect(s9).toMatchObject({ gross: 60_000, refunds: 50_000, deductionTotal: 27_800, net: -17_800, carryIn: 0, payable: -17_800, status: "CARRIED", payout: null });
    // agency, Sept: 3 travel orders — one 50% refunded before the service (net only: 89,000, no refund line), one
    // cancelled same day (all retained), one no-show fulfilled 09-26
    const a9 = st9.find((x) => x.sellerType === "AGENCY")!;
    expect(a9).toMatchObject({ sellerId: "seed_agency_1", gross: 445_000, refunds: 0, deductionTotal: 48_950, net: 396_050, payable: 396_050, status: "CONFIRMED" });
    expect(a9.payout).toMatchObject({ total: 396_050, dueDate: "2026-10-05" });

    // October: order B (paid 10-05) received 10-06; order N paid 10-20 but not received yet → not in October
    orderN = (await O.createOrder(db, admin as never, { inquiryId: await inquiry("SHOP", "shop_item", BASIS_ITEM) })).order.id;
    await pay(orderN, "2026-10-20T10:00:00+09:00", 50_000);
    await O.fulfilOrder(db, admin as never, orderB, { fulfilledAt: "2026-10-06T15:00:00+09:00" });
    const oct = await ST.closeCommerceMonth(db, admin as never, { month: "2026-10" });
    const nNo = (await O.adminOrderView(db, orderN)).orderNo;
    expect(oct.awaitingFulfilment).toMatchObject({ label: "결제 완료 · 이행 대기", orderCount: 1, paidTotal: 50_000, bySupplier: [{ sellerType: "SELLER", sellerId: seller1.id, orderCount: 1, paidTotal: 50_000 }] });
    expect(oct.awaitingFulfilment.orders.map((o) => [o.orderNo, o.paidAmount])).toEqual([[nNo, 50_000]]);
    expect((await ST.commerceMonthOverview(db, { month: "2026-09" })).awaitingFulfilment.orderCount).toBe(0); // paid after September
    const s10 = (oct.statements as St[]).find((x) => x.sellerId === seller1.id)!;
    expect(s10).toMatchObject({ gross: 120_000, net: 106_800, carryIn: -17_800, payable: 89_000, status: "CONFIRMED", orderCount: 1 });
    expect(s10.payout).toMatchObject({ total: 89_000, dueDate: "2026-11-05" });
    expect((await db.sellerSettlement.findUniqueOrThrow({ where: { id: s9.id } })).carriedIntoId).toBe(s10.id);
    // platform-sold orders have no supplier statement
    expect((oct.statements as St[]).every((x) => x.sellerType !== "PLATFORM")).toBe(true);

    // reopen: allowed for the last closed month (pending payout) → same result; earlier month → refused
    expect(await code(ST.closeCommerceMonth(db, admin as never, { month: "2026-08", reopen: true }))).toBe("LATER_MONTH_CLOSED");
    const re = await ST.closeCommerceMonth(db, admin as never, { month: "2026-10", reopen: true });
    expect(re.removedPayouts).toBe(1);
    const s10b = (re.statements as St[]).find((x) => x.sellerId === seller1.id)!;
    expect(s10b).toMatchObject({ payable: 89_000, carryIn: -17_800 });
    expect((await db.sellerSettlement.findUniqueOrThrow({ where: { id: s9.id } })).carriedIntoId).toBe(s10b.id);
    await P.payPayout(db, s10b.payout!.id, { paidAt: "2026-11-04T10:00:00+09:00", bankRef: "KB-1104" }, admin as never);
    expect((await db.sellerSettlement.findUniqueOrThrow({ where: { id: s10b.id } })).status).toBe("PAID");
    // real-estate payout list does not show commerce payouts
    const re2 = await P.listPayouts(db, { month: "2026-10" });
    expect(re2.payouts.some((x) => x.id === s10b.payout!.id)).toBe(false);

    // summary (기간별 / 업체별)
    const byMonth = await ST.commerceSummary(db, admin as never, { groupBy: "month", from: "2026-08", to: "2026-10" });
    const m9 = byMonth.rows.find((x) => x.key === "2026-09")!;
    expect(m9).toMatchObject({ gross: 505_000, refunds: 50_000, supplierNet: 378_250 });
    const bySup = await ST.commerceSummary(db, admin as never, { groupBy: "supplier", from: "2026-08", to: "2026-10" });
    expect(bySup.rows.find((x) => x.sellerId === seller1.id)).toMatchObject({ gross: 300_000, refunds: 50_000, supplierNet: 195_800 });
    expect(await code(ST.commerceSummary(db, seller1 as never, { groupBy: "month", from: "2026-08", to: "2026-10" }))).toBe("FORBIDDEN");
  });

  it("supplier own view: own orders / statements only, no customer data; other supplier sees nothing; STORE / CUSTOMER forbidden", async () => {
    const own = await OWN.supplierOwnSettlement(db, seller1, { from: "2026-08-01", to: "2026-10-31" });
    if (own.kind !== "SELLER") throw new Error("kind");
    expect(own.orders.map((o) => o.orderNo).length).toBe(4); // order A, FIXED item, order B, order N (listed by payment date)
    expect(own.orders.find((o) => o.itemId === BASIS_ITEM)).toMatchObject({ status: "PAID", settleMonth: null });
    const text = JSON.stringify(own);
    expect(text).not.toMatch(/userId|visitorId|inquiryId|storeId|seed_store_1|demo_wechat_01|accountId|wechat/);
    const a = own.orders.find((o) => o.itemId === SELLER_ITEM && o.refundAmount === 20_000)!;
    expect(a).toMatchObject({ amount: 120_000, retainedAmount: 100_000, supplierNet: 89_000 });
    expect(own.statements.map((x) => [x.month, x.status, x.payable])).toEqual([["2026-10", "PAID", 89_000], ["2026-09", "CARRIED", -17_800], ["2026-08", "PAID", 106_800]]);
    const other = await OWN.supplierOwnSettlement(db, seller2, { from: "2026-08-01", to: "2026-10-31" });
    expect(other).toMatchObject({ orders: [], statements: [] });
    const ag = await OWN.supplierOwnSettlement(db, agency, { from: "2026-08-01", to: "2026-10-31" });
    if (ag.kind !== "AGENCY") throw new Error("kind");
    expect(ag.orders.every((o) => o.kind === "TRAVEL")).toBe(true);
    expect(ag.statements).toHaveLength(1);
    expect(await code(OWN.supplierOwnSettlement(db, store1, {}))).toBe("FORBIDDEN");
    expect(await code(OWN.supplierOwnSettlement(db, customer, {}))).toBe("FORBIDDEN");
  });

  it("주문 만들기 고객 찾기: ADMIN finds CUSTOMER accounts by WeChat ID / nickname (PII-logged); suppliers forbidden; own view has no notes with field names", async () => {
    const { lookupCustomers } = await import("@/server/commerce/customer-lookup");
    const before = await db.piiAccessLog.count({ where: { purpose: "admin.orders.customer_lookup" } });
    const r = await lookupCustomers(db, admin, { q: "DEMO_WECHAT_01" }, "ip");
    expect(r.items[0]).toMatchObject({ id: customer.id, wechatId: "demo_wechat_01", active: true });
    expect(r.items.every((x) => x.id !== admin.id)).toBe(true); // customers only
    expect((await lookupCustomers(db, admin, { q: "other" }, "ip")).items.map((x) => x.wechatId)).toContain("w4c_other_customer");
    expect(await db.piiAccessLog.count({ where: { purpose: "admin.orders.customer_lookup" } })).toBeGreaterThan(before);
    expect(await code(lookupCustomers(db, admin, { q: "a" }, "ip"))).not.toBeNull();
    expect(await code(lookupCustomers(db, seller1, { q: "demo_wechat_01" }, "ip"))).toBe("FORBIDDEN");
    for (const a of [seller1, agency, advertiser]) {
      const own = await OWN.supplierOwnSettlement(db, a, {});
      expect(own.note).not.toMatch(/settleMonth|이행/);
      if (own.kind !== "AD") for (const o of own.orders) expect(o.deductions.every((d) => d.amount !== 0 || d.vatAmount !== 0)).toBe(true);
    }
  });

  it("QR store: ADMIN stats aggregate commerce net of refunds by category; the store dashboard never contains it", async () => {
    const full = (await stats.adminStoreStats(admin, "seed_store_1", { from: "2026-08-01", to: "2026-10-31" }, db)) as import("@/server/rbac/serializers").StoreStatsFull;
    // store-attributed, by PAYMENT date (sales statistics, unlike the fulfilment-month settlement): order A (120,000 −
    // 20,000) + order B 120,000 + order N 50,000 (paid in October, not received yet) (LIVING); travel 178,000 − 89,000
    expect(full.commerce).toEqual({ luxury: { count: 0, amount: 0 }, living: { count: 3, amount: 270_000 }, beauty: { count: 0, amount: 0 }, special: { count: 0, amount: 0 }, travel: { count: 1, amount: 89_000 } });
    const dash = await stats.storeDashboard(store1, { from: "2026-08-01", to: "2026-10-31" }, db);
    expect(Object.keys(dash).sort()).toEqual(["consulted", "contracts", "inquiries", "period", "scans", "shares", "sharesNote", "storeCode", "storeId", "storeName", "visitors"]);
    expect(JSON.stringify(dash)).not.toMatch(/commerce|living|travel|270000|89000/i);
    expect(await code(stats.adminStoreStats(store1, "seed_store_1", {}, db))).toBe("FORBIDDEN");
    // orders API is ADMIN only (route-level RBAC)
    const { can } = await import("@/server/rbac/permissions");
    for (const r of ["STORE", "SELLER", "AGENCY", "ADVERTISER", "BROKER", "INTERPRETER", "CUSTOMER"] as const) expect(can(r, "orders:manage")).toBe(false);
  });

  it("partner ad invoices: one per partner-month, pay / void final; advertiser sees own only", async () => {
    const inv = await PI.createPartnerInvoice(db, admin as never, { partnerId: "seed_partner_1", month: "2026-10", amount: 300_000 });
    expect(inv).toMatchObject({ amount: 300_000, vatBp: 1000, vatAmount: 30_000, total: 330_000, status: "ISSUED", splitSnapshot: null });
    expect(await code(PI.createPartnerInvoice(db, admin as never, { partnerId: "seed_partner_1", month: "2026-10", amount: 1 }))).toBe("INVOICE_EXISTS");
    const paid = await PI.payPartnerInvoice(db, admin as never, inv.id, { paidAt: "2026-10-31T10:00:00+09:00", method: "TRANSFER" });
    expect(paid.status).toBe("PAID");
    expect(await code(PI.voidPartnerInvoice(db, admin as never, inv.id, { reason: "x" }))).toBe("INVOICE_NOT_ISSUED");
    expect(await code(db.partnerAdInvoice.update({ where: { id: inv.id }, data: { memo: "x" } }))).toBe("IMMUTABLE_INVOICE");
    const other = await PI.createPartnerInvoice(db, admin as never, { partnerId: "seed_partner_2", month: "2026-10", amount: 100_000 });
    await PI.voidPartnerInvoice(db, admin as never, other.id, { reason: "잘못 입력" });
    await PI.createPartnerInvoice(db, admin as never, { partnerId: "seed_partner_2", month: "2026-10", amount: 120_000 }); // allowed after VOID
    const mine = await OWN.supplierOwnSettlement(db, advertiser, { from: "2026-10-01", to: "2026-10-31" });
    if (mine.kind !== "AD") throw new Error("kind");
    expect(mine.invoices.map((i) => [i.partnerId, i.amount, i.status])).toEqual([["seed_partner_1", 300_000, "PAID"]]);
    const sum = await ST.commerceSummary(db, admin as never, { groupBy: "month", from: "2026-10", to: "2026-10" });
    expect(sum.rows[0]).toMatchObject({ adFees: 300_000, adVat: 30_000 });
  });

  it("customer mypage: own orders / inquiries with customer-language titles; favorites own only", async () => {
    const mine = await ME.myOrders(db, customer, { lang: "zh-CN" });
    expect(mine.items.length).toBeGreaterThanOrEqual(3);
    const a = mine.items.find((o) => o.item.id === SELLER_ITEM)!;
    expect(a.item).toMatchObject({ type: "shop", title: `卖家商品 ${SELLER_ITEM}` });
    expect(JSON.stringify(mine)).not.toMatch(/storeId|sellerId|splits|feeSplit|userId|inquiryId/);
    const theirs = await ME.myOrders(db, customer2, {});
    expect(theirs.items.map((o) => o.orderNo)).toEqual([(await db.order.findUniqueOrThrow({ where: { id: orderC } })).orderNo]);
    const inqs = await ME.myInquiries(db, customer, { lang: "zh-CN" });
    const tour = inqs.items.find((i) => i.kind === "TOUR")!;
    expect(tour).toMatchObject({ target: { type: "travel_product", id: "seed_travel_1", available: true }, details: { date: "2026-09-20" }, canResubmit: true });
    expect(JSON.stringify(inqs)).not.toMatch(/staffMemo|interpreterId|storeId|wechatId|"name"/);
    expect(await code(ME.myOrders(db, store1, {}))).toBe("FORBIDDEN");

    expect(await code(ME.addFavorite(db, customer, { type: "shop", id: "seed_shop_1" }))).toBe("TARGET_NOT_FOUND"); // draft
    await ME.addFavorite(db, customer, { type: "shop", id: "seed_shop_x1" });
    await ME.addFavorite(db, customer, { type: "shop", id: "seed_shop_x1" }); // idempotent
    await ME.addFavorite(db, customer, { type: "listing", id: "seed_r1" });
    await ME.addFavorite(db, customer, { type: "travel", id: "seed_travel_1" });
    await ME.addFavorite(db, customer2, { type: "partner", id: "seed_partner_1" });
    const fav = await ME.listFavorites(db, customer, { lang: "zh-CN" });
    expect(fav.items.map((f) => `${f.type}:${f.id}:${f.available}`).sort()).toEqual(["listing:seed_r1:true", "shop:seed_shop_x1:true", "travel:seed_travel_1:true"]);
    expect((fav.items.find((f) => f.type === "shop")!.item as { text: { title: string } }).text.title).toBe("经典款手提包（示例）");
    expect((await ME.listFavorites(db, customer2, {})).items.map((f) => f.id)).toEqual(["seed_partner_1"]);
    expect(await ME.removeFavorite(db, customer2, { type: "shop", id: "seed_shop_x1" })).toEqual({ removed: 0 }); // cannot remove another customer's
    expect(await ME.removeFavorite(db, customer, { type: "shop", id: "seed_shop_x1" })).toEqual({ removed: 1 });
    expect(await code(ME.addFavorite(db, store1, { type: "shop", id: "seed_shop_x1" }))).toBe("FORBIDDEN");
    // a favorite whose target is hidden later is listed as unavailable
    await db.travelProduct.update({ where: { id: "seed_travel_1" }, data: { status: "hidden" } });
    expect((await ME.listFavorites(db, customer, { type: "travel" })).items[0]).toMatchObject({ available: false, item: null });
    await db.travelProduct.update({ where: { id: "seed_travel_1" }, data: { status: "approved" } });

    // route wiring: session → own favorites; STORE session → 403
    const { createSession } = await import("@/server/auth/session");
    const { COOKIES } = await import("@/server/config");
    const route = await import("@/app/api/me/favorites/route");
    const req = (token: string) => new NextRequest("http://localhost/api/me/favorites?lang=zh-CN", { headers: { cookie: `${COOKIES.session}=${token}` } });
    const { token } = await createSession(customer2.id, "CUSTOMER", null, null);
    // the /api/me routes are gated by the `mypage` feature flag (closed → 404 FEATURE_DISABLED)
    await db.featureFlag.update({ where: { key: "mypage" }, data: { enabled: false } });
    expect((await route.GET(req(token), { params: Promise.resolve({}) } as never)).status).toBe(404);
    await db.featureFlag.update({ where: { key: "mypage" }, data: { enabled: true } });
    const res = await route.GET(req(token), { params: Promise.resolve({}) } as never);
    expect(res.status).toBe(200);
    expect((await res.json()).data.items.map((f: { id: string }) => f.id)).toEqual(["seed_partner_1"]);
    const st = await createSession(store1.id, "STORE", null, null);
    expect((await route.GET(req(st.token), { params: Promise.resolve({}) } as never)).status).toBe(403);
  });

  it("fulfilment-month basis: paid in Oct + received in Dec → December statement; paid & refunded before receipt → no rows; refund after receipt in a closed month → next month negative", async () => {
    type St = { sellerId: string; gross: number; refunds: number; deductionTotal: number; net: number; carryIn: number; payable: number; orderCount: number; status: string; payout: { id: string; total: number; dueDate: string } | null };
    // P: paid in November, cancelled before receipt → full refund (beforeReceipt: "full")
    const p = (await O.createOrder(db, admin as never, { kind: "SHOP", itemId: BASIS_ITEM })).order.id;
    await pay(p, "2026-11-03T10:00:00+09:00", 50_000);
    const nov = await ST.commerceMonthOverview(db, { month: "2026-11" });
    expect(nov.awaitingFulfilment.orders.map((o) => o.id).sort()).toEqual([orderN, p].sort());
    expect(nov.awaitingFulfilment).toMatchObject({ orderCount: 2, paidTotal: 100_000 });
    expect(nov.statements).toEqual([]); // paid ≠ settled
    const cp = await O.cancelOrder(db, admin as never, p, { reason: "수령 전 취소", requestedAt: "2026-11-04T09:00:00+09:00", refund: { method: "WECHAT", refundedAt: "2026-11-04T10:00:00+09:00" } });
    expect(cp.order).toMatchObject({ status: "REFUNDED", refundAmount: 50_000, retainedAmount: 0, settleMonth: null });
    expect(cp.order.refunds[0]).toMatchObject({ ruleCode: "SHOP_BEFORE_RECEIPT", amount: 50_000 });
    expect(cp.order.splits.some((s) => s.kind === "ADJUSTMENT")).toBe(true);
    expect(cp.order.splits.every((s) => s.month === null)).toBe(true);

    // N: paid 10-20 (October), received 12-01 → December
    const fn = await O.fulfilOrder(db, admin as never, orderN, { fulfilledAt: "2026-12-01T10:00:00+09:00" });
    expect(fn.settleMonth).toBe("2026-12");
    expect(fn.splits.every((s) => s.month === "2026-12")).toBe(true);
    expect(await code(db.orderSplit.updateMany({ where: { orderId: orderN }, data: { month: "2026-11" } }))).toBe("IMMUTABLE_SPLIT"); // write-once

    const closeAt = new Date("2027-01-02T00:00:00+09:00");
    const nov2 = await ST.closeCommerceMonth(db, admin as never, { month: "2026-11" }, undefined, closeAt);
    expect(nov2.statements).toEqual([]);
    expect(nov2.awaitingFulfilment.orderCount).toBe(0);
    const dec = await ST.closeCommerceMonth(db, admin as never, { month: "2026-12" }, undefined, closeAt);
    const sts = dec.statements as St[];
    expect(sts.map((x) => x.sellerId)).toEqual([seller1.id]);
    expect(sts[0]).toMatchObject({ gross: 50_000, refunds: 0, deductionTotal: 5_500, net: 44_500, carryIn: 0, payable: 44_500, orderCount: 1, status: "CONFIRMED" });
    expect(sts[0]!.payout).toMatchObject({ total: 44_500, dueDate: "2027-01-05" });

    // refund after receipt dated in the closed December → negative adjustment in January
    const janNow = new Date("2027-01-03T10:00:00+09:00");
    const rn = await O.cancelOrder(db, admin as never, orderN, { reason: "하자", override: { refundAmount: 10_000, reason: "운영자 보상" }, refund: { method: "TRANSFER", refundedAt: "2026-12-20T10:00:00+09:00" } }, undefined, janNow);
    expect(rn.order).toMatchObject({ status: "PARTIALLY_REFUNDED", settleMonth: "2026-12" });
    const adj = rn.order.splits.filter((s) => s.kind === "ADJUSTMENT");
    expect(adj.map((s) => [s.partyCode, s.amount, s.vatAmount, s.month])).toEqual([["PLATFORM", -1_000, -100, "2027-01"], ["SUPPLIER", -8_900, 0, "2027-01"]]);
    expect((await db.payout.findUniqueOrThrow({ where: { id: sts[0]!.payout!.id } })).total).toBe(BigInt(44_500));
    const jan = await ST.commerceMonthOverview(db, { month: "2027-01" }, janNow);
    expect(jan.statements).toEqual([expect.objectContaining({ sellerId: seller1.id, gross: 0, refunds: 10_000, deductionTotal: -1_100, net: -8_900, carryIn: 0, payable: -8_900, status: "PREVIEW" })]);

    // summary by settlement month: P never appears, N in December, its refund in January
    const sum = await ST.commerceSummary(db, admin as never, { groupBy: "month", from: "2026-11", to: "2027-01" });
    expect(sum.rows.map((r) => [r.key, r.gross, r.refunds])).toEqual([["2026-12", 50_000, 0], ["2027-01", 0, 10_000]]);
  });
  it("travel no-show: service date passed only; settles in the service date's month (closed → next open); override refund after → refund month; cancel+override after service → service month", async () => {
    const travelOrder = async (serviceDate: string) => {
      const id = (await O.createOrder(db, admin as never, { kind: "TRAVEL", itemId: "seed_travel_1", qty: 2, serviceDate, userId: customer.id }, undefined, undefined, LEGACY)).order.id;
      await pay(id, "2026-11-25T10:00:00+09:00", 178_000);
      return id;
    };
    // A: service 2027-01-15, processed in February → January (open)
    const a = await travelOrder("2027-01-15");
    expect(await code(O.noShowOrder(db, admin as never, a, {}, undefined, new Date("2027-01-14T10:00:00+09:00")))).toBe("SERVICE_DATE_NOT_PASSED");
    expect(await code(O.noShowOrder(db, admin as never, a, {}, undefined, new Date("2027-01-15T23:59:00+09:00")))).toBe("SERVICE_DATE_NOT_PASSED"); // service day
    const febNow = new Date("2027-02-03T10:00:00+09:00");
    const na = await O.noShowOrder(db, admin as never, a, { note: "현장 미도착" }, undefined, febNow);
    expect(na).toMatchObject({ status: "FULFILLED", fulfilmentType: "NO_SHOW", fulfilmentNote: "현장 미도착", settleMonth: "2027-01", refundAmount: 0, retainedAmount: 178_000 });
    expect(na.splits.every((s) => s.kind === "ORIGINAL" && s.month === "2027-01")).toBe(true);
    expect(await code(O.noShowOrder(db, admin as never, a, {}, undefined, febNow))).toBe("ORDER_NOT_PAID");
    const audit = await db.auditLog.findFirstOrThrow({ where: { targetId: a, action: "order.no_show" } });
    expect(audit.actorId).toBe(admin.id);
    // customer mypage: completed + noShow flag
    const mine = (await ME.myOrders(db, customer, {})).items.find((x) => x.orderNo === na.orderNo)!;
    expect(mine).toMatchObject({ status: "FULFILLED", noShow: true });

    // override refund after the no-show → existing "refund after fulfilment" rule: negative adjustment in the refund month
    const marNow = new Date("2027-03-02T10:00:00+09:00");
    expect(await code(O.cancelOrder(db, admin as never, a, { reason: "노쇼 환불 요청" }, undefined, marNow))).toBe("NOT_CANCELLABLE");
    const ra = await O.cancelOrder(db, admin as never, a, { reason: "노쇼 환불 요청", override: { refundAmount: 78_000, reason: "운영자 예외" }, refund: { method: "TRANSFER" } }, undefined, marNow);
    expect(ra.order).toMatchObject({ status: "PARTIALLY_REFUNDED", fulfilmentType: "NO_SHOW", settleMonth: "2027-01", retainedAmount: 100_000 });
    expect(ra.order.splits.filter((s) => s.kind === "ORIGINAL").every((s) => s.month === "2027-01")).toBe(true);
    const adj = ra.order.splits.filter((s) => s.kind === "ADJUSTMENT");
    expect(adj.length).toBeGreaterThan(0);
    expect(adj.every((s) => s.month === "2027-03")).toBe(true);
    expect(adj.reduce((t, s) => t + s.amount + s.vatAmount, 0)).toBe(-78_000);

    // B: service in a closed month (2026-12, closed above; 2027-01 open) → next open month
    const b = await travelOrder("2026-12-10");
    const nb = await O.noShowOrder(db, admin as never, b, {}, undefined, febNow);
    expect(nb).toMatchObject({ fulfilmentType: "NO_SHOW", settleMonth: "2027-01" });

    // shop orders / unpaid orders cannot be no-shows
    const unpaid = (await O.createOrder(db, admin as never, { kind: "TRAVEL", itemId: "seed_travel_1", qty: 2, serviceDate: "2027-01-05" }, undefined, undefined, LEGACY)).order.id;
    expect(await code(O.noShowOrder(db, admin as never, unpaid, {}, undefined, febNow))).toBe("ORDER_NOT_PAID");
    const shop = (await O.createOrder(db, admin as never, { kind: "SHOP", itemId: BASIS_ITEM })).order.id;
    expect(await code(O.noShowOrder(db, admin as never, shop, {}, undefined, febNow))).toBe("NO_SHOW_TRAVEL_ONLY");
    // normal fulfilment is recorded as NORMAL
    const c0 = await travelOrder("2027-01-20");
    expect((await O.fulfilOrder(db, admin as never, c0, {}, undefined, febNow)).fulfilmentType).toBe("NORMAL");
    await expect(db.order.update({ where: { id: unpaid }, data: { fulfilmentType: "NORMAL" } })).rejects.toThrow(/orders_fulfilment_type_check/);

    // C: no-show handled by cancel + override partial refund (not fulfilled) → the service date's month, not the refund month
    const c = await travelOrder("2027-01-22");
    const rc = await O.cancelOrder(db, admin as never, c, { reason: "노쇼", override: { refundAmount: 50_000, reason: "부분 환불 합의" }, refund: { method: "WECHAT" } }, undefined, marNow);
    expect(rc.order).toMatchObject({ status: "PARTIALLY_REFUNDED", settleMonth: "2027-01", retainedAmount: 128_000, fulfilmentType: null });
    expect(rc.order.splits.every((s) => s.month === "2027-01")).toBe(true);
    // … and a cancellation before the service date still uses the cancellation month
    const e = await travelOrder("2027-04-20");
    const re = await O.cancelOrder(db, admin as never, e, { reason: "고객 사정", requestedAt: "2027-03-01T10:00:00+09:00", override: { refundAmount: 100_000, reason: "협의" }, refund: { method: "WECHAT" } }, undefined, marNow);
    expect(re.order.settleMonth).toBe("2027-03");
  });
});
