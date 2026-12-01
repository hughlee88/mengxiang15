/**
 * Generic amount splitter. Knows nothing about who the parties are: it only sees party type ids + ratios.
 * Pure and integer-only.
 */
import { BP_SCALE, MoneyError } from "@/lib/money";
import { applyRounding, type RoundingRule } from "./rounding";

export interface SplitInputRow {
  partyTypeId: string;
  /** 1/10000 of the total */
  ratioBp: number;
}

export type SplitOutputRow<T extends SplitInputRow> = T & { amount: bigint; isRemainder: false };

export interface RemainderRow {
  partyTypeId: string;
  ratioBp: 0;
  amount: bigint;
  isRemainder: true;
}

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
 * `remainderPartyTypeId`. The result always sums exactly to `total`.
 *
 * If rounding up (CEIL / ROUND) over-allocates, the excess is taken back from the remainder party's own row;
 * if that party has no row large enough, SplitError("ROUNDING_OVERFLOW") is thrown.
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

  const out: Array<SplitOutputRow<T> | RemainderRow> = rows.map((r) => ({
    ...r,
    amount: applyRounding(total * BigInt(r.ratioBp), rounding),
    isRemainder: false as const,
  }));
  const allocated = out.reduce((a, r) => a + r.amount, BigInt(0));
  let remainder = total - allocated;

  if (remainder < BigInt(0)) {
    // over-allocation from rounding up: take it back from the remainder party's largest row
    const own = out
      .filter((r): r is SplitOutputRow<T> => !r.isRemainder && r.partyTypeId === remainderPartyTypeId)
      .sort((a, b) => (b.amount > a.amount ? 1 : b.amount < a.amount ? -1 : 0))[0];
    if (!own || own.amount + remainder < BigInt(0)) {
      throw new SplitError("ROUNDING_OVERFLOW", "rounding over-allocated the total and the remainder party cannot absorb it");
    }
    own.amount += remainder;
    remainder = BigInt(0);
  }
  if (remainder > BigInt(0)) out.push({ partyTypeId: remainderPartyTypeId, ratioBp: 0, amount: remainder, isRemainder: true });
  return out;
}
