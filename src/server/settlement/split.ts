/**
 * Generic amount splitter. Knows nothing about who the parties are: it only sees party type ids + ratios.
 * Pure and integer-only.
 */
import { BP_SCALE, BP_SCALE_BIG, MoneyError } from "@/lib/money";
import { applyRounding, type RoundingRule } from "./rounding";

export interface SplitInputRow {
  partyTypeId: string;
  /** 1/10000 of the total */
  ratioBp: number;
  /**
   * Party display order (party_types.sort). Only used to break ties deterministically when CEIL / ROUND
   * over-allocate; defaults to the row's position in `rows`.
   */
  sort?: number;
}

export type SplitOutputRow<T extends SplitInputRow> = T & { amount: bigint; isRemainder: false };

export interface RemainderRow {
  partyTypeId: string;
  ratioBp: 0;
  amount: bigint;
  isRemainder: true;
}

const ZERO = BigInt(0);

export class SplitError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = "SplitError";
  }
}

/**
 * Splits `total` (원) by `rows` (ratios in bp, sum ≤ 10000bp). Each row's share is rounded with `rounding`;
 * whatever is left (rounding remainder + any unallocated ratio) is returned as one extra `isRemainder` row for
 * `remainderPartyTypeId`. The result always sums exactly to `total` and no amount is negative.
 *
 * FLOOR never over-allocates. CEIL / ROUND can (small totals, many rows): the excess is then taken back from the
 * rows that were rounded UP the most (rounded − exact floor, descending; ties by `sort` (default: input
 * position), then partyTypeId). A row is never reduced below its exact floor share (≥ 0), and Σ floor shares ≤ total,
 * so this always succeeds; SplitError("ROUNDING_OVERFLOW") is only a defensive guard.
 */
export function splitAmount<T extends SplitInputRow>(
  total: bigint,
  rows: readonly T[],
  rounding: RoundingRule,
  remainderPartyTypeId: string,
): Array<SplitOutputRow<T> | RemainderRow> {
  if (typeof total !== "bigint" || total < BigInt(0)) throw new MoneyError("splitAmount: total must be a non-negative bigint");
  if (!remainderPartyTypeId) throw new SplitError("REMAINDER_PARTY_REQUIRED", "remainder party type is required");
  let sumBp = 0;
  for (const r of rows) {
    if (!Number.isSafeInteger(r.ratioBp) || r.ratioBp < 0 || r.ratioBp > BP_SCALE) throw new SplitError("RATIO_INVALID", `invalid ratio for ${r.partyTypeId}`);
    sumBp += r.ratioBp;
  }
  if (sumBp > BP_SCALE) throw new SplitError("SPLIT_SUM_INVALID", `ratios sum to ${sumBp}bp (> ${BP_SCALE}bp)`);

  const out: Array<SplitOutputRow<T>> = rows.map((r) => ({
    ...r,
    amount: applyRounding(total * BigInt(r.ratioBp), rounding),
    isRemainder: false as const,
  }));
  const allocated = out.reduce((a, r) => a + r.amount, ZERO);
  let remainder = total - allocated;

  if (remainder < ZERO) {
    let excess = -remainder;
    const candidates = out
      .map((r, i) => {
        const floor = (total * BigInt(r.ratioBp)) / BP_SCALE_BIG; // exact share rounded down to 1원
        return { r, i, floor, up: r.amount - floor, sort: r.sort ?? i };
      })
      .filter((c) => c.up > ZERO)
      .sort((a, b) => (a.up !== b.up ? (b.up > a.up ? 1 : -1) : a.sort !== b.sort ? a.sort - b.sort : a.r.partyTypeId < b.r.partyTypeId ? -1 : a.r.partyTypeId > b.r.partyTypeId ? 1 : a.i - b.i));
    for (const c of candidates) {
      if (excess === ZERO) break;
      const take = c.up < excess ? c.up : excess;
      c.r.amount -= take;
      excess -= take;
    }
    if (excess > ZERO) throw new SplitError("ROUNDING_OVERFLOW", "rounding over-allocated the total and could not be corrected");
    remainder = ZERO;
  }
  const result: Array<SplitOutputRow<T> | RemainderRow> = out;
  if (remainder > ZERO) result.push({ partyTypeId: remainderPartyTypeId, ratioBp: 0, amount: remainder, isRemainder: true });
  return result;
}
