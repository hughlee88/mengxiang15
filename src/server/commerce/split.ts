/**
 * Commerce order split (HANDOFF 3.6 B). Pure, integer-only (BigInt). Knows no party names: it only reads the order's
 * frozen snapshot (rows = party type + PCT bp / FIXED won, party types' vatOnFee flag, VAT rate, rounding, payees).
 *
 *  - PCT rows: round(base × valueBp / 10000) — "매출 대비 %, 부가세 별도"
 *  - FIXED rows: amountWon × qty
 *  - VAT on a party's fee when its party type has vatOnFee (initial data: the platform), round(fee × vatBp / 10000)
 *  - rows are applied in snapshot order; a fee (+ its VAT) never takes more than what is left: it is capped (FIXED on a
 *    small retained amount after a refund, or PCT + VAT > 100%) and the line is flagged `capped`
 *  - the supplier gets the remainder (≥ 0). Σ(amount + vat) of all lines = base exactly.
 *  - a row whose party type needs a payee (resolver ≠ PLATFORM) but has none at order time (no attributed QR store, no
 *    assigned interpreter): with snapshot `unresolvedShareTo = REMAINDER_PARTY` (owner decision 2026-12-05, frozen from
 *    the real-estate fee rule version in force at order time — one platform-wide rule) the line keeps its party type and
 *    amount but is flagged note UNRESOLVED_TO_PLATFORM and counted as platform revenue; HOLD / older snapshots: no
 *    note (line stays without payee, as before). Amounts are identical either way — only the attribution differs.
 *
 * Refunds re-split the RETAINED amount with the same snapshot; the order_splits ADJUSTMENT rows are the per-line deltas
 * (target − sum so far), so Σ of every row of an order is always paid − refunded.
 */
import { BP_SCALE_BIG, MoneyError } from "@/lib/money";
import type { AccountKind } from "../db/generated/enums";
import { applyRounding, type RoundingRule } from "../settlement/rounding";

const ZERO = BigInt(0);

export interface CommerceSnapshotRow {
  partyTypeId: string;
  accountKind: AccountKind | null;
  accountId: string | null;
  mode: "PCT" | "FIXED";
  valueBp: number | null;
  amountWon: number | null;
}

export interface PayeeRef {
  accountKind: AccountKind | null;
  accountId: string | null;
}

/** orders.fee_split_snapshot (product split version copy + commerce additions frozen at order creation) */
export interface CommerceSnapshot {
  snapshotAt: string;
  versionId: string;
  ownerType: string;
  ownerId: string;
  version: number;
  effectiveFrom: string;
  vatBp: number;
  rows: CommerceSnapshotRow[];
  partyTypes: Record<string, { code: string; nameKo: string; resolver: string; vatOnFee?: boolean }>;
  /** commerce.rounding setting at order time */
  rounding: RoundingRule;
  /** party type of the supplier remainder line (first active PRODUCT_SUPPLIER-resolver type at order time) */
  supplierPartyTypeId: string;
  /** supplier payee (null account = platform-sold product → the platform keeps the remainder) */
  supplier: PayeeRef;
  /** payee of each row (same index as rows), resolved at order time */
  payees: PayeeRef[];
  /** fee rule version rule at order time; absent in older snapshots → HOLD */
  unresolvedShareTo?: "REMAINDER_PARTY" | "HOLD";
}

/** order_splits.note of a line kept by the platform because its party had no payee (same value as real estate) */
export const UNRESOLVED_TO_PLATFORM = "UNRESOLVED_TO_PLATFORM";

export interface SplitLine {
  /** row index in the snapshot; the remainder line has sort = rows.length */
  sort: number;
  partyTypeId: string;
  accountKind: AccountKind | null;
  accountId: string | null;
  mode: "PCT" | "FIXED" | null;
  base: bigint;
  amount: bigint;
  vatAmount: bigint;
  isSupplierRemainder: boolean;
  capped: boolean;
  /** UNRESOLVED_TO_PLATFORM or null */
  note: string | null;
}

function vatOf(snap: CommerceSnapshot, partyTypeId: string, fee: bigint): bigint {
  if (!snap.partyTypes[partyTypeId]?.vatOnFee || snap.vatBp <= 0 || fee <= ZERO) return ZERO;
  return applyRounding(fee * BigInt(snap.vatBp), snap.rounding);
}

/** largest fee a ≤ desired with a + vat(a) ≤ available (vat is non-decreasing in a) */
function maxFit(available: bigint, desired: bigint, vat: (a: bigint) => bigint): bigint {
  let lo = ZERO;
  let hi = desired < available ? desired : available;
  if (hi + vat(hi) <= available) return hi;
  while (lo < hi) {
    const mid = (lo + hi + BigInt(1)) / BigInt(2);
    if (mid + vat(mid) <= available) lo = mid;
    else hi = mid - BigInt(1);
  }
  return lo;
}

export function computeCommerceSplit(snap: CommerceSnapshot, base: bigint, qty: number): { lines: SplitLine[]; capped: boolean } {
  if (typeof base !== "bigint" || base < ZERO) throw new MoneyError("computeCommerceSplit: base must be a non-negative bigint");
  if (!Number.isSafeInteger(qty) || qty < 1) throw new MoneyError("computeCommerceSplit: qty must be a positive integer");
  let available = base;
  let anyCapped = false;
  const lines: SplitLine[] = snap.rows.map((r, i) => {
    const desired = r.mode === "PCT" ? applyRounding(base * BigInt(r.valueBp ?? 0), snap.rounding) : BigInt(r.amountWon ?? 0) * BigInt(qty);
    const vat = (a: bigint) => vatOf(snap, r.partyTypeId, a);
    let amount = desired;
    let capped = false;
    if (amount + vat(amount) > available) {
      amount = maxFit(available, desired, vat);
      capped = true;
      anyCapped = true;
    }
    const vatAmount = vat(amount);
    available -= amount + vatAmount;
    const payee = snap.payees[i] ?? { accountKind: r.accountKind, accountId: r.accountId };
    const resolver = snap.partyTypes[r.partyTypeId]?.resolver;
    const toPlatform = snap.unresolvedShareTo === "REMAINDER_PARTY" && !payee.accountId && resolver !== undefined && resolver !== "PLATFORM";
    return { sort: i, partyTypeId: r.partyTypeId, accountKind: payee.accountKind, accountId: payee.accountId, mode: r.mode, base, amount, vatAmount, isSupplierRemainder: false, capped, note: toPlatform ? UNRESOLVED_TO_PLATFORM : null };
  });
  lines.push({
    sort: snap.rows.length, partyTypeId: snap.supplierPartyTypeId, accountKind: snap.supplier.accountKind, accountId: snap.supplier.accountId,
    mode: null, base, amount: available, vatAmount: ZERO, isSupplierRemainder: true, capped: false, note: null,
  });
  return { lines, capped: anyCapped };
}

export interface ExistingSplitRow {
  sort: number;
  isSupplierRemainder: boolean;
  amount: bigint;
  vatAmount: bigint;
}

/** Delta lines (target − Σ existing per line); lines whose amount and VAT do not change are omitted. */
export function splitDeltas(existing: readonly ExistingSplitRow[], target: readonly SplitLine[]): SplitLine[] {
  const sums = new Map<string, { amount: bigint; vat: bigint }>();
  for (const r of existing) {
    const k = `${r.sort}|${r.isSupplierRemainder}`;
    const s = sums.get(k) ?? { amount: ZERO, vat: ZERO };
    sums.set(k, { amount: s.amount + r.amount, vat: s.vat + r.vatAmount });
  }
  const out: SplitLine[] = [];
  for (const t of target) {
    const s = sums.get(`${t.sort}|${t.isSupplierRemainder}`) ?? { amount: ZERO, vat: ZERO };
    const d = { amount: t.amount - s.amount, vat: t.vatAmount - s.vat };
    if (d.amount !== ZERO || d.vat !== ZERO) out.push({ ...t, amount: d.amount, vatAmount: d.vat });
  }
  return out;
}

export const sumLines = (lines: readonly { amount: bigint; vatAmount: bigint }[]) => lines.reduce((a, l) => a + l.amount + l.vatAmount, ZERO);

/** refund of `refundBp` of `retained` — rounded UP to the won (customer-favourable; the retained part is rounded down) */
export function refundOf(retained: bigint, refundBp: number): bigint {
  if (refundBp <= 0) return ZERO;
  const keep = (retained * BigInt(10000 - refundBp)) / BP_SCALE_BIG;
  return retained - keep;
}
