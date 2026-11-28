import { hash, verify } from "@node-rs/argon2";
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

export type RuleResult = { ok: true } | { ok: false; code: string; message: string };

/** Staff password: 10–128 chars, at least one letter and one digit, not containing the email local part. */
export function checkPasswordRules(pw: unknown, email?: string | null): RuleResult {
  if (typeof pw !== "string") return { ok: false, code: "PASSWORD_REQUIRED", message: "비밀번호를 입력하세요." };
  if (pw.length < AUTH.PASSWORD_MIN || pw.length > AUTH.PASSWORD_MAX)
    return { ok: false, code: "PASSWORD_LENGTH", message: `비밀번호는 ${AUTH.PASSWORD_MIN}~${AUTH.PASSWORD_MAX}자여야 합니다.` };
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw))
    return { ok: false, code: "PASSWORD_WEAK", message: "비밀번호에 영문자와 숫자를 모두 넣어 주세요." };
  const local = email?.split("@")[0]?.toLowerCase();
  if (local && local.length >= 3 && pw.toLowerCase().includes(local))
    return { ok: false, code: "PASSWORD_CONTAINS_EMAIL", message: "비밀번호에 이메일 아이디를 넣을 수 없습니다." };
  return { ok: true };
}

/** Customer PIN: 4–6 digits; rejects all-same digits and straight ascending/descending runs (1234, 654321). */
export function checkPinRules(pin: unknown): RuleResult {
  if (typeof pin !== "string" || !new RegExp(`^\\d{${AUTH.PIN_MIN},${AUTH.PIN_MAX}}$`).test(pin))
    return { ok: false, code: "PIN_FORMAT", message: `PIN은 숫자 ${AUTH.PIN_MIN}~${AUTH.PIN_MAX}자리여야 합니다.` };
  const d = pin.split("").map(Number);
  const allSame = d.every((x) => x === d[0]);
  const asc = d.every((x, i) => i === 0 || x === d[i - 1]! + 1);
  const desc = d.every((x, i) => i === 0 || x === d[i - 1]! - 1);
  if (allSame || asc || desc) return { ok: false, code: "PIN_WEAK", message: "너무 쉬운 PIN입니다. 다른 숫자를 고르세요." };
  return { ok: true };
}
