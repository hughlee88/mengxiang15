import { ApiError } from "../errors";
import { getDb, type User } from "../db";
import { writeAudit } from "../audit";
import { afterFailure, isLocked } from "./lockout";
import { burnVerify, checkPinRules, hashSecret, verifySecret } from "./password";
import { createSession } from "./session";

const INVALID = () => new ApiError(401, "INVALID_CREDENTIALS", "아이디 또는 비밀번호가 올바르지 않습니다.");
const LOCKED = (until: Date) =>
  new ApiError(423, "ACCOUNT_LOCKED", "로그인 시도가 많아 잠시 잠겼습니다. 잠시 후 다시 시도하세요.", { lockedUntil: until.toISOString() });

export function normalizeEmail(e: string): string {
  return e.trim().toLowerCase();
}

/** WeChat IDs are matched case-insensitively; stored lowercase. */
export function normalizeWechatId(w: string): string {
  return w.trim().toLowerCase();
}

export const WECHAT_ID_RE = /^[A-Za-z0-9_\-.+@]{3,40}$/;

async function attempt(user: User | null, secret: string, kind: "password" | "pin", ip: string, ua: string | null) {
  const db = getDb();
  const h = user ? (kind === "password" ? user.passwordHash : user.pinHash) : null;
  if (!user || !h || user.status !== "ACTIVE") {
    await burnVerify(secret);
    throw INVALID();
  }
  if (isLocked(user.lockedUntil)) throw LOCKED(user.lockedUntil!);
  const ok = await verifySecret(h, secret);
  if (!ok) {
    const next = afterFailure(user.failedAttempts);
    await db.user.update({ where: { id: user.id }, data: next });
    await writeAudit(db, { actor: { id: user.id, role: user.role }, action: "auth.login_failed", targetType: "user", targetId: user.id, ip, after: { locked: !!next.lockedUntil } });
    if (next.lockedUntil) throw LOCKED(next.lockedUntil);
    throw INVALID();
  }
  await db.user.update({ where: { id: user.id }, data: { failedAttempts: 0, lockedUntil: null, lastLoginAt: new Date() } });
  await writeAudit(db, { actor: { id: user.id, role: user.role }, action: "auth.login", targetType: "user", targetId: user.id, ip });
  const s = await createSession(user.id, user.role, ip, ua);
  return { user, ...s };
}

export async function loginStaff(email: string, password: string, ip: string, ua: string | null) {
  const user = await getDb().user.findUnique({ where: { email: normalizeEmail(email) } });
  return attempt(user && user.role !== "CUSTOMER" ? user : null, password, "password", ip, ua);
}

export async function loginCustomer(wechatId: string, pin: string, ip: string, ua: string | null) {
  const user = await getDb().user.findUnique({ where: { wechatId: normalizeWechatId(wechatId) } });
  return attempt(user && user.role === "CUSTOMER" ? user : null, pin, "pin", ip, ua);
}

export async function registerCustomer(input: { wechatId: string; nickname: string; pin: string; phone?: string | null }, ip: string, ua: string | null) {
  const wechatId = normalizeWechatId(input.wechatId);
  if (!WECHAT_ID_RE.test(wechatId)) throw new ApiError(400, "WECHAT_ID_FORMAT", "위챗 ID 형식이 올바르지 않습니다.");
  const pinRule = checkPinRules(input.pin);
  if (!pinRule.ok) throw new ApiError(400, pinRule.code, pinRule.message);
  const db = getDb();
  const exists = await db.user.findUnique({ where: { wechatId }, select: { id: true } });
  if (exists) throw new ApiError(409, "WECHAT_ID_TAKEN", "이미 가입된 위챗 ID입니다.");
  const user = await db.user.create({
    data: { role: "CUSTOMER", wechatId, nickname: input.nickname.trim(), phone: input.phone?.trim() || null, pinHash: await hashSecret(input.pin) },
  });
  await writeAudit(db, { actor: { id: user.id, role: user.role }, action: "auth.register", targetType: "user", targetId: user.id, ip });
  const s = await createSession(user.id, user.role, ip, ua);
  return { user, ...s };
}
