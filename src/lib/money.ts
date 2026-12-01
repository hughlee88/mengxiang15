/**
 * Money helpers. All money is integer KRW (원).
 * - DB: BigInt (Postgres bigint)
 * - API JSON: number, only when Number.isSafeInteger; otherwise an error is thrown (never silently rounded)
 * - Ratios: basis points (bp, 1/10000) or per-mille (pm, 1/1000), always integers.
 *
 * No floating point arithmetic is used for money anywhere in this module.
 */

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoneyError";
  }
}

/** 1 = 1/10000. Unit definition of basis points (rates and split ratios), not a business value. */
export const BP_SCALE = 10000;
export const BP_SCALE_BIG = BigInt(BP_SCALE);

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER);

/** DB → API. BigInt (or null) to a JS number. Throws if outside the safe integer range. */
export function moneyToApi(v: bigint): number;
export function moneyToApi(v: bigint | null | undefined): number | null;
export function moneyToApi(v: bigint | null | undefined): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== "bigint") throw new MoneyError("expected bigint");
  if (v > MAX_SAFE || v < MIN_SAFE) throw new MoneyError("money value exceeds safe integer range");
  return Number(v);
}

export interface ParseMoneyOptions {
  /** allow negative amounts (refund adjustments). Default false. */
  allowNegative?: boolean;
}

/**
 * API → DB. Accepts a safe integer number or a string of digits (commas/spaces/₩ are NOT accepted —
 * the client must send a clean value). Returns null for null/undefined/"".
 * Throws MoneyError for floats, NaN, exponent notation, unsafe integers, negatives (unless allowed).
 */
export function moneyFromApi(v: unknown, opts: ParseMoneyOptions = {}): bigint | null {
  if (v === null || v === undefined || v === "") return null;
  let out: bigint;
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v)) throw new MoneyError("money must be a safe integer (원)");
    out = BigInt(v);
  } else if (typeof v === "string") {
    const s = v.trim();
    if (!/^-?\d{1,16}$/.test(s)) throw new MoneyError("money string must contain digits only");
    out = BigInt(s);
    if (out > MAX_SAFE || out < MIN_SAFE) throw new MoneyError("money value exceeds safe integer range");
  } else if (typeof v === "bigint") {
    out = v;
    if (out > MAX_SAFE || out < MIN_SAFE) throw new MoneyError("money value exceeds safe integer range");
  } else {
    throw new MoneyError("invalid money value");
  }
  if (!opts.allowNegative && out < BigInt(0)) throw new MoneyError("money must not be negative");
  return out;
}

/** floor(amount * numerator / denominator), integer only. denominator > 0. */
export function mulDivFloor(amount: bigint, numerator: bigint, denominator: bigint): bigint {
  if (denominator <= BigInt(0)) throw new MoneyError("denominator must be positive");
  const p = amount * numerator;
  const q = p / denominator; // BigInt division truncates toward zero
  // adjust to floor for negative results
  return p % denominator !== BigInt(0) && p < BigInt(0) ? q - BigInt(1) : q;
}

/** amount × bp / 10000, floored to whole won. */
export function applyBp(amount: bigint, bp: number): bigint {
  if (!Number.isSafeInteger(bp)) throw new MoneyError("bp must be an integer");
  return mulDivFloor(amount, BigInt(bp), BP_SCALE_BIG);
}

/** amount × pm / 1000, floored to whole won. */
export function applyPerMille(amount: bigint, pm: number): bigint {
  if (!Number.isSafeInteger(pm)) throw new MoneyError("per-mille must be an integer");
  return mulDivFloor(amount, BigInt(pm), BigInt(1000));
}

/** Display helper: ₩1,234,567 (no float math). */
export function formatWon(v: bigint | number | null | undefined): string {
  if (v === null || v === undefined) return "";
  const b = typeof v === "bigint" ? v : BigInt(v);
  const neg = b < BigInt(0);
  const digits = (neg ? -b : b).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (neg ? "-₩" : "₩") + digits;
}
