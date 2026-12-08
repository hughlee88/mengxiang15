/**
 * Staff password policy — pure (no server imports) so the change-password screen can show and pre-check the same
 * rules the server enforces. Server code imports it through src/server/auth/password.ts.
 */
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

export type RuleResult = { ok: true } | { ok: false; code: string; message: string };

/** the rules in plain words, for screens */
export const PASSWORD_RULES_KO = [
  `${PASSWORD_MIN}자 이상 (${PASSWORD_MAX}자까지)`,
  "영문자와 숫자를 모두 넣기",
  "이메일 아이디(@ 앞부분)는 넣을 수 없음",
] as const;

/** Staff password: 10–128 chars, at least one letter and one digit, not containing the email local part. */
export function checkPasswordRules(pw: unknown, email?: string | null): RuleResult {
  if (typeof pw !== "string") return { ok: false, code: "PASSWORD_REQUIRED", message: "비밀번호를 입력하세요." };
  if (pw.length < PASSWORD_MIN || pw.length > PASSWORD_MAX)
    return { ok: false, code: "PASSWORD_LENGTH", message: `비밀번호는 ${PASSWORD_MIN}~${PASSWORD_MAX}자여야 합니다.` };
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw))
    return { ok: false, code: "PASSWORD_WEAK", message: "비밀번호에 영문자와 숫자를 모두 넣어 주세요." };
  const local = email?.split("@")[0]?.toLowerCase();
  if (local && local.length >= 3 && pw.toLowerCase().includes(local))
    return { ok: false, code: "PASSWORD_CONTAINS_EMAIL", message: "비밀번호에 이메일 아이디를 넣을 수 없습니다." };
  return { ok: true };
}
