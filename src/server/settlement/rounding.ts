/**
 * 끝수 처리 (HANDOFF 3.6 C). Pure, integer-only (BigInt). The rule (mode + unit) is data from the fee rule version.
 */
import { BP_SCALE_BIG, MoneyError } from "@/lib/money";
import type { RoundingMode } from "../db/generated/enums";

export interface RoundingRule {
  mode: RoundingMode;
  /** rounding unit in 원 (1 = whole won, 10 = 십원 단위 …) */
  unit: number;
}

const ZERO = BigInt(0);
const ONE = BigInt(1);
const TWO = BigInt(2);

/**
 * Rounds the exact value `numerator / denominator` (원) to a multiple of `rule.unit`.
 * Default denominator is the basis-point scale, i.e. pass `amount × ratioBp` as the numerator.
 * FLOOR = 절사, CEIL = 절상, ROUND = 사사오입(half up). Negative values are rejected (amounts are never negative here).
 */
export function applyRounding(numerator: bigint, rule: RoundingRule, denominator: bigint = BP_SCALE_BIG): bigint {
  if (typeof numerator !== "bigint" || typeof denominator !== "bigint") throw new MoneyError("applyRounding: bigint required");
  if (denominator <= ZERO) throw new MoneyError("applyRounding: denominator must be positive");
  if (numerator < ZERO) throw new MoneyError("applyRounding: negative amounts are not supported");
  if (!Number.isSafeInteger(rule.unit) || rule.unit < 1) throw new MoneyError("applyRounding: unit must be a positive integer");
  const unit = BigInt(rule.unit);
  const d = denominator * unit;
  let q: bigint;
  switch (rule.mode) {
    case "FLOOR":
      q = numerator / d;
      break;
    case "CEIL":
      q = numerator / d + (numerator % d === ZERO ? ZERO : ONE);
      break;
    case "ROUND":
      q = (TWO * numerator + d) / (TWO * d);
      break;
    default:
      throw new MoneyError(`applyRounding: unknown mode ${String(rule.mode)}`);
  }
  return q * unit;
}
