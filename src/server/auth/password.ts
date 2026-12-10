import { hash, verify } from "@node-rs/argon2";
import type { RuleResult } from "@/lib/password-rules";
import { AUTH } from "../config";

// argon2id with library defaults (m=19456 KiB, t=2, p=1 — OWASP minimum recommendation).
export async function hashSecret(plain: string): Promise<string> {
  return hash(plain);
}

export async function verifySecret(hashStr: string, plain: string): Promise<boolean> {
  try {
    return await verify(hashStr, plain);
  } catch {
    return false;
  }
}

/** Used to keep timing similar when the account does not exist. */
let dummyHash: Promise<string> | null = null;
export async function burnVerify(plain: string): Promise<void> {
  dummyHash ??= hash("dummy-password-for-timing");
  await verifySecret(await dummyHash, plain);
}

/** staff password policy lives in src/lib (shared with the change-password screen) */
export { checkPasswordRules, type RuleResult } from "@/lib/password-rules";

/**
 * Customer PIN (registration and PIN change): exactly AUTH.PIN_LENGTH (6) digits; rejects all-same digits and
 * straight ascending/descending runs (000000, 123456, 654321). Login still accepts older 4–6 digit PINs.
 */
export function checkPinRules(pin: unknown): RuleResult {
  if (typeof pin !== "string" || !new RegExp(`^\\d{${AUTH.PIN_LENGTH}}$`).test(pin))
    return { ok: false, code: "PIN_FORMAT", message: `PIN은 숫자 ${AUTH.PIN_LENGTH}자리여야 합니다.` };
  const d = pin.split("").map(Number);
  const allSame = d.every((x) => x === d[0]);
  const asc = d.every((x, i) => i === 0 || x === d[i - 1]! + 1);
  const desc = d.every((x, i) => i === 0 || x === d[i - 1]! - 1);
  if (allSame || asc || desc) return { ok: false, code: "PIN_WEAK", message: "너무 쉬운 PIN입니다. 다른 숫자를 고르세요." };
  return { ok: true };
}
