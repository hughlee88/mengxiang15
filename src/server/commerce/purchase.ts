/**
 * 플랫폼 매입 상품 (owner decision 2026-12-09) — pure helpers, integer-only (BigInt). No DB, no party names.
 *
 * Two kinds of shop suppliers:
 *  · 직접 판매자 (sellerType SELLER): unchanged — the product fee split gives the platform its fee, the seller the
 *    remainder (src/server/commerce/split.ts). No cost price.
 *  · 상품 공급자 (sellerType PLATFORM + purchaseSource SUPPLIER): the platform buys the item at 매입가 (unitCost) and
 *    resells it. The supplier is owed unitCost × qty at fulfilment; 플랫폼 자체 재고 (OWN_STOCK) has a cost but nothing
 *    payable. Legacy PLATFORM items without a cost: cost unknown → "매입가 미입력", flagged, no margin.
 *
 * Gross profit (매출이익) of a platform-listed order:
 *   platformShare = Σ lines the platform keeps (platform-resolver rows incl. their notional VAT, rows kept by the
 *                   platform because their party had no payee, and the remainder line — the platform is the "supplier"
 *                   of its own listing) = retained amount − shares of OTHER parties with a payee (e.g. a QR store or an
 *                   interpreter when their % > 0)
 *   margin        = platformShare − recognised purchase cost
 * i.e. sale − cost − other parties' shares. The platform's own fee row on its own listing (and its VAT) is internal, so
 * it is folded into the margin instead of being counted twice. Margin may be negative (shown as is).
 */
import { BP_SCALE_BIG } from "@/lib/money";
import { UNRESOLVED_TO_PLATFORM } from "./split";

const ZERO = BigInt(0);

export type PurchaseSourceT = "SUPPLIER" | "OWN_STOCK";

export interface PurchaseInfo {
  source: PurchaseSourceT | null;
  shopSupplierId: string | null;
  unitCost: bigint | null;
}

/** what an ADMIN-side view of a platform item / order should flag */
export type PurchaseFlag = "COST_MISSING" | "SOURCE_MISSING" | null;

/** Platform item (or order) purchase state. SELLER / AGENCY rows → null (not applicable). */
export function purchaseFlag(sellerType: string, p: PurchaseInfo): PurchaseFlag {
  if (sellerType !== "PLATFORM") return null;
  if (!p.source) return "SOURCE_MISSING";
  if (p.unitCost === null) return "COST_MISSING";
  return null;
}

/** margin amount + ratio of the sale (bp, truncated toward zero). sale 0 → bp null. */
export function marginOf(platformShare: bigint, cost: bigint, sale: bigint): { amount: bigint; bp: number | null } {
  const amount = platformShare - cost;
  return { amount, bp: sale > ZERO ? Number((amount * BP_SCALE_BIG) / sale) : null };
}

/** quick editor / list estimate before any order: sale − cost (other parties' shares not included) */
export function itemMarginEstimate(price: bigint | null, unitCost: bigint | null) {
  if (price === null || unitCost === null) return null;
  return marginOf(price, unitCost, price);
}

export interface ShareRow {
  accountId: string | null;
  isSupplierRemainder: boolean;
  amount: bigint;
  vatAmount: bigint;
  note: string | null;
  resolver: string | undefined;
}

/**
 * Σ(amount + VAT) of the rows of a PLATFORM-listed order that stay with the platform. Rows with a payee account
 * (QR store, interpreter …) are other parties' shares and are excluded. HOLD rows without payee (older snapshots) are
 * excluded too (not the platform's yet).
 */
export function platformShareOf(rows: readonly ShareRow[]): bigint {
  let s = ZERO;
  for (const r of rows) {
    if (r.accountId) continue;
    if (r.isSupplierRemainder || r.resolver === "PLATFORM" || r.note === UNRESOLVED_TO_PLATFORM) s += r.amount + r.vatAmount;
  }
  return s;
}

export interface CostRow {
  qty: number;
  unitCost: bigint;
  amount: bigint;
  shopSupplierId: string | null;
}

/** ORIGINAL cost row at fulfilment (null when the order has no cost: legacy / not a platform purchase) */
export function originalCost(order: { purchaseSource: string | null; shopSupplierId: string | null; unitCost: bigint | null; qty: number }): CostRow | null {
  if (!order.purchaseSource || order.unitCost === null) return null;
  return { qty: order.qty, unitCost: order.unitCost, amount: order.unitCost * BigInt(order.qty), shopSupplierId: order.purchaseSource === "SUPPLIER" ? order.shopSupplierId : null };
}

/**
 * Was the item returned by this cancellation? (drives the supplier payable reversal)
 *  - before fulfilment there is nothing to reverse (no cost row exists: nothing was payable)
 *  - explicit operator answer (cancel body `itemReturned`) wins
 *  - otherwise: same-day unopened return (rule SHOP_SAME_DAY_UNOPENED) or quantity put back into stock
 * An ADMIN override partial refund without the item coming back leaves the payable unchanged.
 */
export function itemReturned(x: { fulfilled: boolean; explicit?: boolean; ruleCode: string; restockedQty: number }): boolean {
  if (!x.fulfilled) return false;
  if (x.explicit !== undefined) return x.explicit;
  return x.ruleCode === "SHOP_SAME_DAY_UNOPENED" || x.restockedQty > 0;
}

/** ADJUSTMENT row reversing what is still recognised (Σ existing rows); null when nothing is left */
export function costReversal(existing: readonly CostRow[]): CostRow | null {
  const qty = existing.reduce((a, r) => a + r.qty, 0);
  const amount = existing.reduce((a, r) => a + r.amount, ZERO);
  if (qty <= 0 || amount === ZERO) return null;
  const first = existing[0]!;
  return { qty: -qty, unitCost: first.unitCost, amount: -(first.unitCost * BigInt(qty)), shopSupplierId: first.shopSupplierId };
}

export interface SupplierStatementTotals {
  gross: bigint;
  returns: bigint;
  net: bigint;
  orderIds: string[];
  returnCount: number;
}

/** Pure: supplier statement figures of a set of cost rows (one supplier). gross − returns = net. */
export function supplierStatementTotals(rows: readonly { orderId: string; kind: string; amount: bigint }[]): SupplierStatementTotals {
  let gross = ZERO;
  let returns = ZERO;
  let returnCount = 0;
  for (const r of rows) {
    if (r.kind === "ORIGINAL") gross += r.amount;
    else {
      returns -= r.amount;
      returnCount += 1;
    }
  }
  return { gross, returns, net: gross - returns, orderIds: [...new Set(rows.map((r) => r.orderId))], returnCount };
}
