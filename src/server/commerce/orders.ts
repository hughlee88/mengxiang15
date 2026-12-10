/**
 * Commerce orders (HANDOFF 4장 6번; phase 1 = no PG, the operator records payments manually). ADMIN only.
 *
 *  create  — from a SHOP / TOUR inquiry (customer, attributed QR store and assigned interpreter come from the inquiry)
 *            or directly. Freezes: unit price, product fee split version (+ party types, VAT rate, rounding, payees) and
 *            the refund policy in force. ORIGINAL order_splits are computed now (month null until fulfilled).
 *  confirm — 결제 확인 (method / amount = order amount / paidAt / reference). Shop stock is taken here (409 OUT_OF_STOCK).
 *            No settlement month yet: the platform holds the customer's money until fulfilment ("결제 완료 · 이행 대기").
 *  fulfil  — shop: received by the customer (the KST day of receipt drives the refund rule); travel: service done.
 *            Settlement month (owner decision 2026-12-05) = KST month of fulfilledAt, or the next month not yet closed;
 *            written once on the ORIGINAL order_splits and orders.settle_month. fulfilmentType NORMAL.
 *  no-show — travel only (owner decision): PAID and the service date (KST) has passed → FULFILLED with fulfilmentType
 *            NO_SHOW, nothing refunded (the payment is the agency's sale). Settlement month = KST month of the SERVICE
 *            DATE (next open month when closed), not the month it was processed. A later ADMIN override refund follows
 *            the "after fulfilment" rule below.
 *  close   — FULFILLED → CLOSED (no more cancellation except ADMIN override).
 *  cancel  — refund per the order's refund policy snapshot (or ADMIN override with reason). The retained amount is
 *            re-split with the same snapshot; ADJUSTMENT rows hold the deltas.
 *            · after fulfilment: ADJUSTMENT rows go to the refund's KST month (or the next open month when that month is
 *              already closed — paid records are never touched) = negative adjustment.
 *            · before fulfilment (the cancellation ends the order): fully refunded → no month on any row (never in a
 *              statement); something retained (travel cancellation fee, same-day cancellation, override) → ORIGINAL and
 *              ADJUSTMENT rows get the KST month of the cancellation (refundedAt; requestedAt when nothing is refunded) or the next open month, and statements
 *              show only the net (see statementTotals). Exception: a travel order cancelled after its service date
 *              (= a no-show handled by ADMIN override with a partial refund) uses the service date's month instead.
 */
import { moneyToApi } from "@/lib/money";
import { writeAudit } from "../audit";
import { ApiError, notFound } from "../errors";
import { Prisma, type Db, type Role, type Tx } from "../db";
import { contentPartnerActive } from "../partner-status";
import { AccountKind, type OrderStatus } from "../db/generated/enums";
import { getSettingRow } from "../settings";
import { getSetting } from "../settings";
import { accountNames } from "../settlement/contract-settlement";
import { kstMonthOf, nextMonth } from "../settlement/months";
import { buildProductFeeSplitSnapshot, getProductSplitAt } from "../settlement/product-fee-splits";
import { getFeeRuleVersionAt } from "../settlement/fee-rules";
import { parsePeriod } from "../stores/stats";
import { evaluateShop, evaluateTravel, serviceDatePassed, serviceMonth, type RefundEvaluation, type RefundPolicySnapshot, type ShopRefundRule, type TravelTier } from "./refund-rules";
import { cancelSchema, confirmPaymentSchema, fulfilSchema, noShowSchema, orderCreateSchema, orderListQuery, refundQuoteSchema } from "./schemas";
import { computeCommerceSplit, refundOf, splitDeltas, sumLines, type CommerceSnapshot, type PayeeRef, type SplitLine } from "./split";
import { costReversal, itemReturned, marginOf, originalCost, platformShareOf, purchaseFlag } from "./purchase";

type DbLike = Db | Tx;
type Actor = { id: string; role: Role };

/** clock-skew tolerance for operator-entered times (technical, not a business value) */
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;
const ZERO = BigInt(0);
const SHOP_CATEGORY = { luxury: "LUXURY", living: "LIVING", beauty: "BEAUTY", special: "SPECIAL" } as const;
const TERMINAL: OrderStatus[] = ["CANCELLED", "REFUNDED", "PARTIALLY_REFUNDED"];

function assertNotFuture(d: Date, now: Date, code: string) {
  if (d.getTime() > now.getTime() + FUTURE_TOLERANCE_MS) throw new ApiError(400, code, "미래 시각은 입력할 수 없습니다.");
}

/** first month ≥ `month` without a commerce closing (rows never land in a closed month) */
export async function openCommerceMonth(db: DbLike, month: string): Promise<string> {
  const closed = new Set((await db.commerceClosing.findMany({ where: { month: { gte: month } }, select: { month: true } })).map((c) => c.month));
  let m = month;
  while (closed.has(m)) m = nextMonth(m);
  return m;
}

export function supplierPayee(sellerType: string, sellerId: string | null): PayeeRef {
  if (sellerType === "SELLER" && sellerId) return { accountKind: AccountKind.USER, accountId: sellerId };
  if (sellerType === "AGENCY" && sellerId) return { accountKind: AccountKind.AGENCY, accountId: sellerId };
  return { accountKind: null, accountId: null };
}

// ───────────────────────────── serialize ─────────────────────────────

export const orderInclude = {
  splits: {
    include: { partyType: { select: { code: true, nameKo: true, resolver: true } }, payout: { select: { id: true, month: true, status: true, paidAt: true } } },
    orderBy: [{ createdAt: "asc" }, { sort: "asc" }],
  },
  refunds: { orderBy: { createdAt: "asc" } },
  purchaseCosts: { orderBy: { createdAt: "asc" } },
  shopSupplier: { select: { id: true, name: true } },
} satisfies Prisma.OrderInclude;
export type OrderFull = Prisma.OrderGetPayload<{ include: typeof orderInclude }>;

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

export function retainedOf(o: { paidAmount: bigint | null; refundAmount: bigint }) {
  return (o.paidAmount ?? ZERO) - o.refundAmount;
}

function serializeAdminOrder(o: OrderFull, names: Map<string, string>) {
  const snap = o.feeSplitSnapshot as unknown as CommerceSnapshot;
  const supplier = supplierPayee(o.sellerType, o.sellerId);
  return {
    id: o.id,
    orderNo: o.orderNo,
    kind: o.kind,
    category: o.category,
    itemId: o.itemId,
    itemTitle: o.itemTitle,
    sellerType: o.sellerType,
    sellerId: o.sellerId,
    sellerName: supplier.accountId ? (names.get(`${supplier.accountKind}:${supplier.accountId}`) ?? null) : null,
    inquiryId: o.inquiryId,
    userId: o.userId,
    storeId: o.storeId,
    storeName: o.storeId ? (names.get(`STORE:${o.storeId}`) ?? null) : null,
    qty: o.qty,
    unitPrice: moneyToApi(o.unitPrice),
    amount: moneyToApi(o.amount),
    priceNote: o.priceNote,
    serviceDate: day(o.serviceDate),
    memo: o.memo,
    status: o.status,
    payment: o.paidAt
      ? { method: o.paymentMethod, amount: moneyToApi(o.paidAmount), paidAt: iso(o.paidAt), reference: o.paymentRef, confirmedBy: o.confirmedBy, confirmedAt: iso(o.confirmedAt) }
      : null,
    fulfilledAt: iso(o.fulfilledAt),
    /** NORMAL | NO_SHOW (null until fulfilled) */
    fulfilmentType: o.fulfilmentType,
    fulfilmentNote: o.fulfilmentNote,
    closedAt: iso(o.closedAt),
    cancelledAt: iso(o.cancelledAt),
    cancelReason: o.cancelReason,
    refundAmount: moneyToApi(o.refundAmount),
    /** paid − refunded: the sales amount kept for settlement */
    retainedAmount: moneyToApi(retainedOf(o)),
    settleMonth: o.settleMonth,
    stockDeducted: o.stockDeducted,
    feeSplit: { versionId: o.feeSplitVersionId, version: snap?.version ?? null, vatBp: snap?.vatBp ?? null, rounding: snap?.rounding ?? null },
    refundPolicy: o.refundPolicySnapshot ?? null,
    splits: o.splits.map((s) => ({
      id: s.id,
      kind: s.kind,
      refundId: s.refundId,
      sort: s.sort,
      partyTypeId: s.partyTypeId,
      partyCode: s.partyType.code,
      partyName: s.partyType.nameKo,
      accountKind: s.accountKind,
      accountId: s.accountId,
      accountName: s.accountKind && s.accountId ? (names.get(`${s.accountKind}:${s.accountId}`) ?? null) : null,
      mode: s.mode,
      base: moneyToApi(s.base),
      amount: moneyToApi(s.amount),
      vatAmount: moneyToApi(s.vatAmount),
      isSupplierRemainder: s.isSupplierRemainder,
      /** UNRESOLVED_TO_PLATFORM: no payee at order time — kept by the platform */
      note: s.note,
      month: s.month,
      settlementId: s.settlementId,
      payout: s.payout ? { id: s.payout.id, month: s.payout.month, status: s.payout.status, paidAt: iso(s.payout.paidAt) } : null,
    })),
    /** current per-line totals (ORIGINAL + ADJUSTMENT) */
    lines: currentLines(o).map((l) => ({ ...l, amount: moneyToApi(l.amount), vatAmount: moneyToApi(l.vatAmount) })),
    refunds: o.refunds.map(serializeRefund),
    /** 플랫폼 매입 상품 (ADMIN only — orders are ADMIN-only): frozen cost / supplier, recognised cost, margin */
    purchase: purchaseOfOrder(o),
    createdBy: o.createdBy,
    createdAt: iso(o.createdAt),
  };
}

/**
 * Purchase block of a PLATFORM shop order (null for seller / agency orders and platform travel products).
 * margin = platform share of the retained amount − cost (recognised cost once fulfilled; the frozen unit cost × qty as
 * an estimate before). Legacy orders without unit cost: flag COST_MISSING / SOURCE_MISSING, margin null.
 */
export function purchaseOfOrder(o: OrderFull) {
  if (o.sellerType !== "PLATFORM" || o.kind !== "SHOP") return null;
  const flag = purchaseFlag(o.sellerType, { source: o.purchaseSource, shopSupplierId: o.shopSupplierId, unitCost: o.unitCost });
  const snap = o.feeSplitSnapshot as unknown as CommerceSnapshot;
  const share = platformShareOf(o.splits.map((s) => ({ accountId: s.accountId, isSupplierRemainder: s.isSupplierRemainder, amount: s.amount, vatAmount: s.vatAmount, note: s.note, resolver: s.partyType.resolver ?? snap?.partyTypes?.[s.partyTypeId]?.resolver })));
  const recognised = o.purchaseCosts.reduce((a, c) => a + c.amount, ZERO);
  // before fulfilment the cost is an estimate (frozen unit cost × qty); an order cancelled before fulfilment has none
  const settled = o.fulfilledAt !== null || TERMINAL.includes(o.status);
  const cost = o.unitCost === null ? null : settled ? recognised : o.unitCost * BigInt(o.qty);
  const retained = o.paidAt ? retainedOf(o) : o.amount;
  const m = cost === null ? null : marginOf(share, cost, retained);
  return {
    source: o.purchaseSource,
    shopSupplierId: o.shopSupplierId,
    supplierName: o.shopSupplier?.name ?? null,
    unitCost: moneyToApi(o.unitCost),
    costTotal: o.unitCost === null ? null : moneyToApi(o.unitCost * BigInt(o.qty)),
    /** Σ order_purchase_costs (fulfilment − returns) */
    costRecognised: moneyToApi(recognised),
    /** what the platform keeps of the retained amount (fee rows, unresolved shares, remainder) */
    platformShare: moneyToApi(share),
    margin: m ? { amount: moneyToApi(m.amount), bp: m.bp, estimate: !settled } : null,
    flag,
    costRows: o.purchaseCosts.map((c) => ({ id: c.id, kind: c.kind, qty: c.qty, unitCost: moneyToApi(c.unitCost), amount: moneyToApi(c.amount), month: c.month, statementId: c.statementId, shopSupplierId: c.shopSupplierId })),
  };
}

function serializeRefund(r: OrderFull["refunds"][number]) {
  return {
    id: r.id, amount: moneyToApi(r.amount), computedAmount: moneyToApi(r.computedAmount), retainedAfter: moneyToApi(r.retainedAfter),
    method: r.method, refundedAt: iso(r.refundedAt), reference: r.reference, reason: r.reason, requestedAt: iso(r.requestedAt), unopened: r.unopened,
    ruleCode: r.ruleCode, ruleDetail: r.ruleDetail, overrideReason: r.overrideReason, restockedQty: r.restockedQty, createdBy: r.createdBy, createdAt: iso(r.createdAt),
  };
}

/** per snapshot line: Σ amount / VAT of all rows so far */
export function currentLines(o: Pick<OrderFull, "splits">) {
  const m = new Map<string, { sort: number; partyTypeId: string; partyCode: string; partyName: string; isSupplierRemainder: boolean; accountKind: string | null; accountId: string | null; amount: bigint; vatAmount: bigint }>();
  for (const s of o.splits) {
    const k = `${s.sort}|${s.isSupplierRemainder}`;
    const cur = m.get(k) ?? { sort: s.sort, partyTypeId: s.partyTypeId, partyCode: s.partyType.code, partyName: s.partyType.nameKo, isSupplierRemainder: s.isSupplierRemainder, accountKind: s.accountKind, accountId: s.accountId, amount: ZERO, vatAmount: ZERO };
    cur.amount += s.amount;
    cur.vatAmount += s.vatAmount;
    m.set(k, cur);
  }
  return [...m.values()].sort((a, b) => a.sort - b.sort);
}

async function namesFor(db: DbLike, orders: OrderFull[]) {
  return accountNames(db, [
    ...orders.flatMap((o) => o.splits),
    ...orders.map((o) => supplierPayee(o.sellerType, o.sellerId)),
    ...orders.map((o) => ({ accountKind: o.storeId ? "STORE" : null, accountId: o.storeId })),
  ]);
}

export async function adminOrderView(db: DbLike, id: string) {
  const o = await db.order.findUnique({ where: { id }, include: orderInclude });
  if (!o) throw notFound();
  return serializeAdminOrder(o, await namesFor(db, [o]));
}

// ───────────────────────────── create ─────────────────────────────

interface ItemInfo {
  /** 플랫폼 매입 상품 (PLATFORM shop items): frozen into the order */
  purchase: { purchaseSource: "SUPPLIER" | "OWN_STOCK" | null; shopSupplierId: string | null; unitCost: bigint | null };
  ownerType: "SHOP_ITEM" | "TRAVEL_PRODUCT";
  category: "LUXURY" | "LIVING" | "BEAUTY" | "SPECIAL" | "TRAVEL";
  price: bigint;
  sellerType: "PLATFORM" | "SELLER" | "AGENCY";
  sellerId: string | null;
  stock: number | null;
  minPeople: number | null;
  capacity: number | null;
  unit: string | null;
}

async function loadItem(db: DbLike, kind: "SHOP" | "TRAVEL", id: string): Promise<ItemInfo> {
  if (kind === "SHOP") {
    const it = await db.shopItem.findUnique({ where: { id }, select: { cat: true, price: true, sellerType: true, sellerId: true, status: true, stock: true, purchaseSource: true, shopSupplierId: true, unitCost: true } });
    if (!it) throw new ApiError(404, "ITEM_NOT_FOUND", "상품을 찾을 수 없습니다.");
    if (it.status !== "approved") throw new ApiError(409, "ITEM_NOT_AVAILABLE", "공개(승인)된 상품만 주문할 수 있습니다.", { status: it.status });
    // 거래 중단 (src/server/partner-status.ts): the item is hidden from customers while its supplier is inactive
    if (!(await contentPartnerActive(db, "SHOP_ITEM", it)))
      throw new ApiError(409, "PARTNER_INACTIVE", "거래 중지된 공급자의 상품이라 고객 화면에서 숨겨져 있어 주문할 수 없습니다.", { status: it.status });
    // a cost without a source cannot exist (DB check); a source without a cost is recorded as cost null (flagged)
    const purchase = it.sellerType === "PLATFORM" ? { purchaseSource: it.unitCost === null ? null : it.purchaseSource, shopSupplierId: it.unitCost === null ? null : it.shopSupplierId, unitCost: it.unitCost } : { purchaseSource: null, shopSupplierId: null, unitCost: null };
    return { purchase, ownerType: "SHOP_ITEM", category: SHOP_CATEGORY[it.cat], price: it.price, sellerType: it.sellerType, sellerId: it.sellerId, stock: it.stock, minPeople: null, capacity: null, unit: null };
  }
  const tp = await db.travelProduct.findUnique({ where: { id }, select: { price: true, agencyId: true, status: true, capacity: true, minPeople: true, unit: true } });
  if (!tp) throw new ApiError(404, "ITEM_NOT_FOUND", "여행 상품을 찾을 수 없습니다.");
  if (tp.status !== "approved") throw new ApiError(409, "ITEM_NOT_AVAILABLE", "공개(승인)된 상품만 주문할 수 있습니다.", { status: tp.status });
  if (!(await contentPartnerActive(db, "TRAVEL_PRODUCT", tp)))
    throw new ApiError(409, "PARTNER_INACTIVE", "거래 중지된 여행사의 상품이라 고객 화면에서 숨겨져 있어 주문할 수 없습니다.", { status: tp.status });
  return {
    purchase: { purchaseSource: null, shopSupplierId: null, unitCost: null },
    ownerType: "TRAVEL_PRODUCT", category: "TRAVEL", price: tp.price, sellerType: tp.agencyId ? "AGENCY" : "PLATFORM", sellerId: tp.agencyId,
    stock: null, minPeople: tp.minPeople, capacity: tp.capacity, unit: tp.unit,
  };
}

const INQUIRY_ORDER_KIND: Record<string, { kind: "SHOP" | "TRAVEL"; targetType: string }> = {
  SHOP: { kind: "SHOP", targetType: "shop_item" },
  TOUR: { kind: "TRAVEL", targetType: "travel_product" },
  TRAVEL: { kind: "TRAVEL", targetType: "travel_product" },
};

async function refundPolicyAt(db: DbLike, kind: "SHOP" | "TRAVEL", at: Date): Promise<RefundPolicySnapshot> {
  if (kind === "TRAVEL") {
    const row = await getSettingRow(db, "refund.travel.tiers", at);
    const value = await getSetting(db, "refund.travel.tiers", at);
    return { kind: "TRAVEL", settingKey: "refund.travel.tiers", settingId: row!.id, effectiveFrom: row!.effectiveFrom.toISOString(), value };
  }
  const row = await getSettingRow(db, "refund.shop", at);
  const value = await getSetting(db, "refund.shop", at);
  return { kind: "SHOP", settingKey: "refund.shop", settingId: row!.id, effectiveFrom: row!.effectiveFrom.toISOString(), value };
}

function lineCreate(l: SplitLine, extra: { kind: "ORIGINAL" | "ADJUSTMENT"; month: string | null; refundId?: string }) {
  return {
    kind: extra.kind, refundId: extra.refundId ?? null, month: extra.month, partyTypeId: l.partyTypeId, accountKind: l.accountKind, accountId: l.accountId,
    mode: l.mode, base: l.base, amount: l.amount, vatAmount: l.vatAmount, isSupplierRemainder: l.isSupplierRemainder, sort: l.sort, note: l.note,
  };
}

/**
 * Freezes the product fee split in force at `now` into a CommerceSnapshot (+ party types, VAT rate, rounding, payees
 * resolved from the given QR store / interpreter / supplier, the platform-wide unresolved-share rule). Shared by orders
 * and travel bookings (src/server/travel/bookings.ts). 409 FEE_SPLIT_MISSING when the product has no split.
 */
export async function freezeCommerceSnapshot(
  tx: DbLike,
  ownerType: "SHOP_ITEM" | "TRAVEL_PRODUCT",
  itemId: string,
  ctx: { storeId: string | null; interpreterId: string | null; supplier: PayeeRef },
  now: Date,
) {
  const version = await getProductSplitAt(tx, ownerType, itemId, now);
  if (!version) throw new ApiError(409, "FEE_SPLIT_MISSING", "상품의 수수료 배분이 없습니다. 운영자가 배분을 먼저 저장하세요.");
  const vatBp = await getSetting(tx, "tax.vat.bp", now);
  const rounding = await getSetting(tx, "commerce.rounding", now);
  const parties = await tx.partyType.findMany({ orderBy: [{ sort: "asc" }, { code: "asc" }] });
  const supplierPt = parties.find((p) => p.active && p.resolver === "PRODUCT_SUPPLIER");
  if (!supplierPt) throw new ApiError(500, "SUPPLIER_PARTY_TYPE_MISSING", "판매자(공급자) 당사자 유형이 없습니다.");
  const resolverOf = new Map(parties.map((p) => [p.id, p.resolver]));
  const base = await buildProductFeeSplitSnapshot(tx, version, vatBp);
  const payees: PayeeRef[] = version.rows.map((r) => {
    if (r.accountKind && r.accountId) return { accountKind: r.accountKind, accountId: r.accountId };
    switch (resolverOf.get(r.partyTypeId)) {
      case "ATTRIBUTED_STORE":
        return ctx.storeId ? { accountKind: AccountKind.STORE, accountId: ctx.storeId } : { accountKind: null, accountId: null };
      case "ASSIGNED_INTERPRETER":
        return ctx.interpreterId ? { accountKind: AccountKind.USER, accountId: ctx.interpreterId } : { accountKind: null, accountId: null };
      case "PRODUCT_SUPPLIER":
        return ctx.supplier;
      default:
        return { accountKind: null, accountId: null };
    }
  });
  // owner decision 2026-12-05: the platform-wide rule for shares without a payee lives on the fee rule version
  const unresolvedShareTo = (await getFeeRuleVersionAt(tx, now))?.unresolvedShareTo ?? "HOLD";
  const snap: CommerceSnapshot = { ...(base as unknown as Omit<CommerceSnapshot, "rounding" | "supplierPartyTypeId" | "supplier" | "payees">), rounding, supplierPartyTypeId: supplierPt.id, supplier: ctx.supplier, payees, unresolvedShareTo };
  return { version, snap };
}

/** Korean message of the 2026-12-09 rule (also shown by the admin UI) */
export const TRAVEL_AGENCY_COLLECTS_MESSAGE =
  "여행사 상품은 플랫폼 주문을 만들지 않습니다 (2026-12-09 사업자 결정: 여행사가 고객 대금을 직접 받습니다). 상담 관리의 문의 화면에서 '예약 실적'으로 기록하고, 수수료는 '여행사 실적·수수료'에서 관리하세요.";

/**
 * POST /api/admin/orders. Travel products of a registered agency are refused with 409 TRAVEL_AGENCY_COLLECTS (owner
 * decision 2026-12-09: the agency collects the money; results are travel bookings, src/server/travel/bookings.ts).
 * Platform-run travel products (no agency) and shop items keep this flow. Existing travel orders stay readable and keep
 * every later step (payment, fulfilment, no-show, cancellation, closing).
 * `opts.legacyTravel` skips the refusal — tests / data repair only (reproducing pre-2026-12-09 orders); no API route sets it.
 */
export async function createOrder(db: Db, actor: Actor, body: unknown, ip?: string, now = new Date(), opts: { legacyTravel?: boolean } = {}) {
  const b = orderCreateSchema.parse(body);
  let inq: { id: string; kind: string; targetType: string | null; targetId: string | null; userId: string | null; visitorId: string | null; storeId: string | null; interpreterId: string | null; checkIn: Date | null; details: unknown } | null = null;
  if (b.inquiryId) {
    inq = await db.inquiry.findUnique({ where: { id: b.inquiryId }, select: { id: true, kind: true, targetType: true, targetId: true, userId: true, visitorId: true, storeId: true, interpreterId: true, checkIn: true, details: true } });
    if (!inq) throw new ApiError(404, "INQUIRY_NOT_FOUND", "문의를 찾을 수 없습니다.");
    if (!INQUIRY_ORDER_KIND[inq.kind]) throw new ApiError(400, "INQUIRY_NOT_COMMERCE", "쇼핑·여행 문의에서만 주문을 만들 수 있습니다.", { kind: inq.kind });
    if (b.userId || b.storeId) throw new ApiError(400, "ATTRIBUTION_FROM_INQUIRY", "문의에서 만든 주문의 고객·귀속 매장은 문의 기록을 따릅니다 (매장 변경은 문의의 귀속 매장 변경으로).");
  }
  const map = inq ? INQUIRY_ORDER_KIND[inq.kind]! : null;
  const kind = map?.kind ?? b.kind;
  if (!kind) throw new ApiError(400, "KIND_REQUIRED", "주문 종류(SHOP / TRAVEL)를 입력하세요.");
  if (map && b.kind && b.kind !== map.kind) throw new ApiError(400, "KIND_MISMATCH", "문의 종류와 주문 종류가 다릅니다.");
  const itemId = b.itemId ?? (inq && inq.targetType === map?.targetType ? inq.targetId : null);
  if (!itemId) throw new ApiError(400, "ITEM_REQUIRED", "상품을 선택하세요.");
  const item = await loadItem(db, kind, itemId);
  if (kind === "TRAVEL" && item.sellerType === "AGENCY" && !opts.legacyTravel)
    throw new ApiError(409, "TRAVEL_AGENCY_COLLECTS", TRAVEL_AGENCY_COLLECTS_MESSAGE, { inquiryId: inq?.id ?? null, itemId });

  if (b.userId) {
    const u = await db.user.findUnique({ where: { id: b.userId }, select: { role: true } });
    if (u?.role !== "CUSTOMER") throw new ApiError(400, "USER_NOT_CUSTOMER", "고객 계정이 아닙니다.");
  }
  if (b.storeId && !(await db.store.findUnique({ where: { id: b.storeId }, select: { id: true } }))) throw new ApiError(400, "STORE_NOT_FOUND", "매장을 찾을 수 없습니다.");

  let serviceDate: string | null = null;
  if (kind === "TRAVEL") {
    const d = (inq?.details as { date?: unknown } | null)?.date;
    serviceDate = b.serviceDate ?? (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null) ?? (inq?.checkIn ? day(inq.checkIn) : null);
    if (!serviceDate) throw new ApiError(400, "SERVICE_DATE_REQUIRED", "여행 이용일을 입력하세요.");
    if (item.unit === "per_person") {
      if (item.minPeople && b.qty < item.minPeople) throw new ApiError(400, "QTY_BELOW_MIN", `최소 ${item.minPeople}명입니다.`);
      if (item.capacity && b.qty > item.capacity) throw new ApiError(400, "QTY_ABOVE_CAPACITY", `최대 ${item.capacity}명입니다.`);
    }
  } else if (b.serviceDate) throw new ApiError(400, "SERVICE_DATE_NOT_ALLOWED", "이용일은 여행 상품에만 입력합니다.");
  if (kind === "SHOP" && item.stock !== null && item.stock < b.qty) throw new ApiError(409, "OUT_OF_STOCK", "재고가 부족합니다.", { stock: item.stock });

  const unitPrice = b.unitPrice ?? item.price;
  if (unitPrice !== item.price && !b.priceNote) throw new ApiError(400, "PRICE_NOTE_REQUIRED", "상품 가격과 다른 단가는 사유를 입력하세요.", { price: moneyToApi(item.price) });
  const amount = unitPrice * BigInt(b.qty);
  const storeId = inq ? inq.storeId : (b.storeId ?? null);

  const { id, warnings } = await db.$transaction(
    async (tx) => {
      const { version, snap } = await freezeCommerceSnapshot(tx, item.ownerType, itemId, { storeId, interpreterId: inq?.interpreterId ?? null, supplier: supplierPayee(item.sellerType, item.sellerId) }, now);
      const { lines, capped } = computeCommerceSplit(snap, amount, b.qty);
      const policy = await refundPolicyAt(tx, kind, now);
      const title = (await tx.contentI18n.findUnique({ where: { ownerType_ownerId_lang: { ownerType: item.ownerType, ownerId: itemId, lang: "ko" } }, select: { title: true } }))?.title ?? "";
      const o = await tx.order.create({
        data: {
          kind, category: item.category, itemId, itemTitle: title, sellerType: item.sellerType, sellerId: item.sellerId, inquiryId: inq?.id ?? null,
          userId: inq ? inq.userId : (b.userId ?? null), visitorId: inq?.visitorId ?? null, storeId, qty: b.qty, unitPrice, amount,
          priceNote: unitPrice !== item.price ? (b.priceNote ?? null) : null, serviceDate: serviceDate ? new Date(`${serviceDate}T00:00:00.000Z`) : null,
          memo: b.memo ?? "", feeSplitVersionId: version.id, feeSplitSnapshot: snap as unknown as Prisma.InputJsonValue,
          refundPolicySnapshot: policy as unknown as Prisma.InputJsonValue, createdBy: actor.id,
          // 플랫폼 매입 상품 snapshot (owner decision 2026-12-09): later item cost edits never change this order
          purchaseSource: item.purchase.purchaseSource, shopSupplierId: item.purchase.shopSupplierId, unitCost: item.purchase.unitCost,
          splits: { create: lines.map((l) => lineCreate(l, { kind: "ORIGINAL", month: null })) },
        },
      });
      const warnings = capped ? ["FEE_SPLIT_EXCEEDS_PRICE"] : [];
      if (kind === "SHOP" && item.sellerType === "PLATFORM" && item.purchase.unitCost === null) warnings.push("PURCHASE_COST_MISSING");
      await writeAudit(tx, { actor, action: "order.create", targetType: "order", targetId: o.id, after: { orderNo: o.orderNo, kind, itemId, qty: b.qty, unitPrice, amount, inquiryId: inq?.id ?? null, storeId, feeSplitVersionId: version.id, refundPolicy: policy.settingId, purchase: { ...item.purchase }, warnings }, ip });
      return { id: o.id, warnings };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
  return { order: await adminOrderView(db, id), warnings };
}

// ───────────────────────────── list / get ─────────────────────────────

/** GET /api/admin/orders?status&kind&sellerType&sellerId&storeId&inquiryId&q&from&to&dateField */
export async function listOrders(db: Db, q: unknown, now = new Date()) {
  const b = orderListQuery.parse(q);
  const where: Prisma.OrderWhereInput = {};
  if (b.status) where.status = b.status;
  if (b.kind) where.kind = b.kind;
  if (b.sellerType) where.sellerType = b.sellerType;
  if (b.sellerId) where.sellerId = b.sellerId;
  if (b.storeId) where.storeId = b.storeId;
  if (b.inquiryId) where.inquiryId = b.inquiryId;
  if (b.q) where.orderNo = { contains: b.q.toUpperCase() };
  let period: { from: string; to: string } | null = null;
  if (b.from || b.to) {
    const p = parsePeriod(b, now);
    period = { from: p.from, to: p.to };
    if (b.dateField === "paid") where.paidAt = { gte: p.start, lt: p.end };
    else where.createdAt = { gte: p.start, lt: p.end };
  }
  const rows = await db.order.findMany({ where, include: orderInclude, orderBy: { createdAt: "desc" }, take: 500 });
  const names = await namesFor(db, rows);
  return { period, items: rows.map((o) => serializeAdminOrder(o, names)) };
}

// ───────────────────────────── payment / fulfilment / close ─────────────────────────────

async function guardedUpdate(tx: Tx, id: string, from: OrderStatus[], data: Prisma.OrderUncheckedUpdateManyInput) {
  const u = await tx.order.updateMany({ where: { id, status: { in: from } }, data });
  if (u.count !== 1) throw new ApiError(409, "STATUS_CHANGED", "다른 사용자가 먼저 처리했습니다. 새로고침 후 다시 시도하세요.");
}

/** POST /api/admin/orders/:id/confirm-payment {method, amount, paidAt, reference?} — 결제 확인 */
export async function confirmPayment(db: Db, actor: Actor, id: string, body: unknown, ip?: string, now = new Date()) {
  const b = confirmPaymentSchema.parse(body);
  const paidAt = new Date(b.paidAt);
  assertNotFuture(paidAt, now, "PAID_AT_IN_FUTURE");
  await db.$transaction(
    async (tx) => {
      const o = await tx.order.findUnique({ where: { id } });
      if (!o) throw notFound();
      if (o.status !== "PENDING_PAYMENT") throw new ApiError(409, "ORDER_NOT_PENDING_PAYMENT", "결제 대기 상태가 아닙니다.", { status: o.status });
      if (b.amount !== o.amount) throw new ApiError(400, "PAID_AMOUNT_MISMATCH", "결제 금액이 주문 금액과 다릅니다 (부분 결제는 지원하지 않습니다).", { orderAmount: moneyToApi(o.amount) });
      let stockDeducted = 0;
      if (o.kind === "SHOP") {
        const u = await tx.shopItem.updateMany({ where: { id: o.itemId, stock: { gte: o.qty } }, data: { stock: { decrement: o.qty } } });
        if (u.count !== 1) throw new ApiError(409, "OUT_OF_STOCK", "재고가 부족합니다. 결제 확인 전에 재고를 확인하세요.");
        stockDeducted = o.qty;
      }
      // no settlement month here: it is assigned at fulfilment (owner decision 2026-12-05)
      await guardedUpdate(tx, id, ["PENDING_PAYMENT"], {
        status: "PAID", paymentMethod: b.method, paidAmount: b.amount, paidAt, paymentRef: b.reference ?? null, confirmedBy: actor.id, confirmedAt: now, stockDeducted,
      });
      await writeAudit(tx, { actor, action: "order.payment.confirm", targetType: "order", targetId: id, before: { status: o.status }, after: { status: "PAID", method: b.method, amount: b.amount, paidAt, reference: b.reference ?? null, stockDeducted }, ip });
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
  return adminOrderView(db, id);
}

/** POST /api/admin/orders/:id/fulfil {fulfilledAt?} — shop: received by the customer; travel: service done */
export async function fulfilOrder(db: Db, actor: Actor, id: string, body: unknown, ip?: string, now = new Date()) {
  const b = fulfilSchema.parse(body ?? {});
  const at = b.fulfilledAt ? new Date(b.fulfilledAt) : now;
  assertNotFuture(at, now, "FULFILLED_AT_IN_FUTURE");
  await db.$transaction(
    async (tx) => {
      const o = await tx.order.findUnique({ where: { id }, select: { status: true, paidAt: true, qty: true, purchaseSource: true, shopSupplierId: true, unitCost: true } });
      if (!o) throw notFound();
      if (o.status !== "PAID") throw new ApiError(409, "ORDER_NOT_PAID", "결제 확인된 주문만 완료 처리할 수 있습니다.", { status: o.status });
      if (o.paidAt && at.getTime() < o.paidAt.getTime()) throw new ApiError(400, "FULFILLED_BEFORE_PAID", "완료 시각이 결제 시각보다 앞설 수 없습니다.", { paidAt: o.paidAt.toISOString() });
      // settlement month = KST month of fulfilment (next open month when already closed); written once
      const month = await openCommerceMonth(tx, kstMonthOf(at));
      await guardedUpdate(tx, id, ["PAID"], { status: "FULFILLED", fulfilledAt: at, fulfilledBy: actor.id, fulfilmentType: "NORMAL", settleMonth: month });
      await tx.orderSplit.updateMany({ where: { orderId: id, kind: "ORIGINAL", month: null }, data: { month } });
      // 플랫폼 매입 상품: the purchase cost (supplier payable when bought from a supplier) is recognised in the same month
      const cost = originalCost(o);
      if (cost) await tx.orderPurchaseCost.create({ data: { orderId: id, kind: "ORIGINAL", shopSupplierId: cost.shopSupplierId, qty: cost.qty, unitCost: cost.unitCost, amount: cost.amount, month, createdBy: actor.id } });
      await writeAudit(tx, { actor, action: "order.fulfil", targetType: "order", targetId: id, before: { status: o.status }, after: { status: "FULFILLED", fulfilledAt: at, settleMonth: month, purchaseCost: cost ? { amount: cost.amount, shopSupplierId: cost.shopSupplierId } : null }, ip });
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
  return adminOrderView(db, id);
}

/**
 * POST /api/admin/orders/:id/no-show {note?} — travel: the customer did not appear. No refund (rules); the payment becomes
 * the agency's sale. Allowed for PAID travel orders whose service date (KST) has passed. Settlement month = KST month of
 * the service date, or the next open month when that month is already closed.
 */
export async function noShowOrder(db: Db, actor: Actor, id: string, body: unknown, ip?: string, now = new Date()) {
  const b = noShowSchema.parse(body ?? {});
  await db.$transaction(
    async (tx) => {
      const o = await tx.order.findUnique({ where: { id }, select: { status: true, kind: true, serviceDate: true } });
      if (!o) throw notFound();
      if (o.kind !== "TRAVEL") throw new ApiError(409, "NO_SHOW_TRAVEL_ONLY", "노쇼 처리는 여행 주문에만 할 수 있습니다.", { kind: o.kind });
      if (o.status !== "PAID") throw new ApiError(409, "ORDER_NOT_PAID", "결제 확인된(이용 전) 주문만 노쇼 처리할 수 있습니다.", { status: o.status });
      if (!o.serviceDate) throw new ApiError(409, "SERVICE_DATE_MISSING", "여행 이용일이 없는 주문입니다.");
      if (!serviceDatePassed(o.serviceDate, now))
        throw new ApiError(409, "SERVICE_DATE_NOT_PASSED", "이용일(한국 시간)이 지난 뒤에만 노쇼 처리할 수 있습니다.", { serviceDate: day(o.serviceDate) });
      const month = await openCommerceMonth(tx, serviceMonth(o.serviceDate));
      const note = b.note ? b.note : null;
      await guardedUpdate(tx, id, ["PAID"], { status: "FULFILLED", fulfilledAt: now, fulfilledBy: actor.id, fulfilmentType: "NO_SHOW", fulfilmentNote: note, settleMonth: month });
      await tx.orderSplit.updateMany({ where: { orderId: id, kind: "ORIGINAL", month: null }, data: { month } });
      await writeAudit(tx, {
        actor, action: "order.no_show", targetType: "order", targetId: id, before: { status: o.status },
        after: { status: "FULFILLED", fulfilmentType: "NO_SHOW", fulfilledAt: now, serviceDate: day(o.serviceDate), settleMonth: month, note }, ip,
      });
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
  return adminOrderView(db, id);
}

/** POST /api/admin/orders/:id/close — FULFILLED → CLOSED */
export async function closeOrder(db: Db, actor: Actor, id: string, ip?: string, now = new Date()) {
  await db.$transaction(async (tx) => {
    const o = await tx.order.findUnique({ where: { id }, select: { status: true } });
    if (!o) throw notFound();
    if (o.status !== "FULFILLED") throw new ApiError(409, "ORDER_NOT_FULFILLED", "완료(수령·이용) 처리된 주문만 종료할 수 있습니다.", { status: o.status });
    await guardedUpdate(tx, id, ["FULFILLED"], { status: "CLOSED", closedAt: now, closedBy: actor.id });
    await writeAudit(tx, { actor, action: "order.close", targetType: "order", targetId: id, before: { status: o.status }, after: { status: "CLOSED" }, ip });
  });
  return adminOrderView(db, id);
}

// ───────────────────────────── refund quote / cancel ─────────────────────────────

type OrderRow = Prisma.OrderGetPayload<{ include: { splits: true } }>;

interface Quote {
  orderStatus: OrderStatus;
  requestedAt: string;
  paid: boolean;
  /** paid − refunded before this cancellation */
  retainedBefore: bigint;
  evaluation: (RefundEvaluation & { closed?: boolean }) | { ruleCode: "UNPAID" | "NO_POLICY"; cancellable: boolean; refundBp: number; note: string };
  /** shop, received, same KST day: staff must record whether the returned item is unopened */
  unopenedRequired: boolean;
  refundAmount: bigint;
  retainedAfter: bigint;
  policy: RefundPolicySnapshot | null;
}

function quoteFor(o: OrderRow, requestedAt: Date, unopened: boolean | undefined): Quote {
  if (TERMINAL.includes(o.status)) throw new ApiError(409, "ORDER_ALREADY_CANCELLED", "이미 취소·환불된 주문입니다.", { status: o.status });
  const policy = (o.refundPolicySnapshot ?? null) as RefundPolicySnapshot | null;
  const base = { orderStatus: o.status, requestedAt: requestedAt.toISOString(), policy };
  if (o.status === "PENDING_PAYMENT")
    return { ...base, paid: false, retainedBefore: ZERO, evaluation: { ruleCode: "UNPAID", cancellable: true, refundBp: 0, note: "결제 전 취소 — 환불할 금액이 없습니다." }, unopenedRequired: false, refundAmount: ZERO, retainedAfter: ZERO };
  const retainedBefore = retainedOf(o);
  if (!policy)
    return { ...base, paid: true, retainedBefore, evaluation: { ruleCode: "NO_POLICY", cancellable: false, refundBp: 0, note: "환불 규정 스냅샷이 없는 주문입니다 (운영자 예외 처리만 가능)." }, unopenedRequired: false, refundAmount: ZERO, retainedAfter: retainedBefore };
  let ev: RefundEvaluation & { closed?: boolean };
  let unopenedRequired = false;
  if (policy.kind === "TRAVEL") {
    if (!o.serviceDate) throw new ApiError(409, "SERVICE_DATE_MISSING", "여행 이용일이 없는 주문입니다.");
    ev = evaluateTravel(policy.value as TravelTier[], o.serviceDate, requestedAt);
  } else {
    const rule = policy.value as ShopRefundRule;
    ev = evaluateShop(rule, o.fulfilledAt, requestedAt, unopened);
    unopenedRequired = ev.received === true && ev.sameDay === true && rule.fullRefundSameDayUnopened && unopened === undefined;
  }
  if (o.status === "CLOSED") ev = { ...ev, cancellable: false, closed: true, note: `${ev.note} (종료된 주문 — 운영자 예외 처리만 가능)` };
  const refundAmount = ev.cancellable ? refundOf(retainedBefore, ev.refundBp) : ZERO;
  return { ...base, paid: true, retainedBefore, evaluation: ev, unopenedRequired, refundAmount, retainedAfter: retainedBefore - refundAmount };
}

function quoteView(q: Quote, o: OrderRow, preview: SplitLine[] | null) {
  return {
    orderId: o.id, orderNo: o.orderNo, orderStatus: q.orderStatus, requestedAt: q.requestedAt, paid: q.paid,
    paidAmount: moneyToApi(o.paidAmount), refundedSoFar: moneyToApi(o.refundAmount),
    retainedBefore: moneyToApi(q.retainedBefore), refundAmount: moneyToApi(q.refundAmount), retainedAfter: moneyToApi(q.retainedAfter),
    cancellable: q.evaluation.cancellable, ruleCode: q.evaluation.ruleCode, refundBp: q.evaluation.refundBp, evaluation: q.evaluation, unopenedRequired: q.unopenedRequired,
    policy: q.policy ? { kind: q.policy.kind, settingKey: q.policy.settingKey, settingId: q.policy.settingId, effectiveFrom: q.policy.effectiveFrom, value: q.policy.value } : null,
    /** shares of the retained amount after this refund (re-split with the order snapshot) */
    splitAfter: preview?.map((l) => ({ sort: l.sort, partyTypeId: l.partyTypeId, isSupplierRemainder: l.isSupplierRemainder, accountKind: l.accountKind, accountId: l.accountId, amount: moneyToApi(l.amount), vatAmount: moneyToApi(l.vatAmount), capped: l.capped })) ?? null,
  };
}

/** POST /api/admin/orders/:id/refund-quote {requestedAt?, unopened?} — what a cancellation now would refund (nothing is written) */
export async function refundQuote(db: Db, id: string, body: unknown, now = new Date()) {
  const b = refundQuoteSchema.parse(body ?? {});
  const o = await db.order.findUnique({ where: { id }, include: { splits: true } });
  if (!o) throw notFound();
  const requestedAt = b.requestedAt ? new Date(b.requestedAt) : now;
  const q = quoteFor(o, requestedAt, b.unopened);
  const preview = q.paid ? computeCommerceSplit(o.feeSplitSnapshot as unknown as CommerceSnapshot, q.retainedAfter, o.qty).lines : null;
  return quoteView(q, o, preview);
}

/**
 * POST /api/admin/orders/:id/cancel {reason, requestedAt?, unopened?, refund?: {method, refundedAt?, reference?},
 * override?: {refundAmount, reason}, restock?}
 */
export async function cancelOrder(db: Db, actor: Actor, id: string, body: unknown, ip?: string, now = new Date()) {
  const b = cancelSchema.parse(body);
  const requestedAt = b.requestedAt ? new Date(b.requestedAt) : now;
  assertNotFuture(requestedAt, now, "REQUESTED_AT_IN_FUTURE");
  const out = await db.$transaction(
    async (tx) => {
      const o = await tx.order.findUnique({ where: { id }, include: { splits: true, purchaseCosts: true } });
      if (!o) throw notFound();
      const q = quoteFor(o, requestedAt, b.unopened);
      if (!q.paid) {
        if (b.override || b.refund) throw new ApiError(400, "NOTHING_TO_REFUND", "결제 전 주문은 환불할 금액이 없습니다.");
        await guardedUpdate(tx, id, ["PENDING_PAYMENT"], { status: "CANCELLED", cancelledAt: now, cancelledBy: actor.id, cancelReason: b.reason });
        await writeAudit(tx, { actor, action: "order.cancel", targetType: "order", targetId: id, before: { status: o.status }, after: { status: "CANCELLED", reason: b.reason, paid: false }, ip });
        return { refundId: null };
      }
      if (q.unopenedRequired && !b.override) throw new ApiError(400, "UNOPENED_REQUIRED", "수령 당일 반품은 미개봉 여부(unopened)를 기록하세요.");
      if (!b.override && !q.evaluation.cancellable) throw new ApiError(409, "NOT_CANCELLABLE", q.evaluation.note, quoteView(q, o, null));
      const refund = b.override ? b.override.refundAmount : q.refundAmount;
      if (refund > q.retainedBefore) throw new ApiError(400, "REFUND_EXCEEDS_PAID", "환불 금액이 남은 결제 금액보다 큽니다.", { retainedBefore: moneyToApi(q.retainedBefore) });
      if (refund > ZERO && !b.refund) throw new ApiError(400, "REFUND_METHOD_REQUIRED", "환불 방법을 입력하세요.");
      const refundedAt = b.refund?.refundedAt ? new Date(b.refund.refundedAt) : now;
      assertNotFuture(refundedAt, now, "REFUNDED_AT_IN_FUTURE");
      const retainedAfter = q.retainedBefore - refund;

      // stock: back into stock before receipt / same-day unopened return (default) — or as the operator says
      let restockedQty = 0;
      if (o.kind === "SHOP" && o.stockDeducted > 0) {
        const def = !o.fulfilledAt || q.evaluation.ruleCode === "SHOP_SAME_DAY_UNOPENED";
        if (b.restock ?? def) {
          restockedQty = o.stockDeducted;
          await tx.shopItem.update({ where: { id: o.itemId }, data: { stock: { increment: restockedQty } } });
        }
      }

      const r = await tx.orderRefund.create({
        data: {
          orderId: id, amount: refund, computedAmount: q.refundAmount, retainedAfter, method: refund > ZERO ? b.refund!.method : (b.refund?.method ?? null), refundedAt,
          reference: b.refund?.reference ?? null, reason: b.reason, requestedAt, unopened: b.unopened ?? null,
          ruleCode: b.override ? "ADMIN_OVERRIDE" : q.evaluation.ruleCode, overrideReason: b.override?.reason ?? null, restockedQty, createdBy: actor.id,
          ruleDetail: { policy: q.policy, evaluation: q.evaluation, computedAmount: moneyToApi(q.refundAmount), retainedBefore: moneyToApi(q.retainedBefore) } as unknown as Prisma.InputJsonValue,
        },
      });
      // re-split the retained amount with the order snapshot → deltas
      const target = computeCommerceSplit(o.feeSplitSnapshot as unknown as CommerceSnapshot, retainedAfter, o.qty).lines;
      const deltas = splitDeltas(o.splits, target);
      if (sumLines(deltas) !== -refund) throw new ApiError(500, "SPLIT_MISMATCH", "환불 배분 계산이 맞지 않습니다.");
      // settlement month: after fulfilment → refund month (negative adjustment). Before fulfilment the cancellation ends
      // the order: nothing retained → no month on any row (never in a statement); otherwise the retained net settles in
      // the cancellation month (refundedAt; requestedAt when nothing is refunded, e.g. travel same-day cancellation).
      // travel cancelled after its service date (no-show handled by override): the retained net settles in the service
      // date's month like an explicit no-show — not in the refund month (QA)
      const fulfilled = o.fulfilledAt !== null;
      const monthAt = refund > ZERO ? refundedAt : requestedAt;
      const afterService = !fulfilled && o.kind === "TRAVEL" && o.serviceDate !== null && serviceDatePassed(o.serviceDate, requestedAt);
      const baseMonth = afterService ? serviceMonth(o.serviceDate!) : kstMonthOf(monthAt);
      const month = fulfilled || retainedAfter > ZERO ? await openCommerceMonth(tx, baseMonth) : null;
      const totalRefund = o.refundAmount + refund;
      const status: OrderStatus = totalRefund === ZERO ? "CANCELLED" : totalRefund === o.paidAmount ? "REFUNDED" : "PARTIALLY_REFUNDED";
      await guardedUpdate(tx, id, [o.status], {
        status, refundAmount: totalRefund, refundedAt: refund > ZERO ? refundedAt : o.refundedAt, cancelledAt: now, cancelledBy: actor.id, cancelReason: b.reason,
        stockDeducted: o.stockDeducted - restockedQty, ...(!fulfilled && month ? { settleMonth: month } : {}),
      });
      if (deltas.length) await tx.orderSplit.createMany({ data: deltas.map((l) => ({ orderId: id, ...lineCreate(l, { kind: "ADJUSTMENT", month, refundId: r.id }) })) });
      if (!fulfilled && month) await tx.orderSplit.updateMany({ where: { orderId: id, kind: "ORIGINAL", month: null }, data: { month } });
      // 플랫폼 매입 상품: the item came back after receipt → reverse the recognised cost (supplier payable) in the refund's
      // settlement month. Before receipt nothing was recognised (nothing payable). Item not returned (e.g. an ADMIN
      // override partial refund) → the payable stays.
      const returned = itemReturned({ fulfilled, explicit: b.itemReturned, ruleCode: r.ruleCode, restockedQty });
      const reversal = returned && month ? costReversal(o.purchaseCosts) : null;
      if (reversal) await tx.orderPurchaseCost.create({ data: { orderId: id, kind: "ADJUSTMENT", refundId: r.id, shopSupplierId: reversal.shopSupplierId, qty: reversal.qty, unitCost: reversal.unitCost, amount: reversal.amount, month: month!, createdBy: actor.id } });
      await writeAudit(tx, {
        actor, action: b.override ? "order.cancel.override" : "order.cancel", targetType: "order", targetId: id, before: { status: o.status, refundAmount: o.refundAmount },
        after: { status, refund, computed: q.refundAmount, ruleCode: r.ruleCode, beforeFulfilment: !fulfilled, afterService, itemReturned: returned, costReversed: reversal ? reversal.amount : null, overrideReason: b.override?.reason ?? null, reason: b.reason, month, restockedQty, policySettingId: q.policy?.settingId ?? null }, ip,
      });
      return { refundId: r.id };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
  return { ...out, order: await adminOrderView(db, id) };
}
