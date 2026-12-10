import { z } from "zod";
import { ApiError, unauthorized } from "../errors";
import { getDb, type User } from "../db";
import { writeAudit } from "../audit";
import { afterFailure, isLocked } from "./lockout";
import { burnVerify, checkPasswordRules, checkPinRules, hashSecret, verifySecret } from "./password";
import { createSession, type SessionUser } from "./session";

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

/**
 * Counts one failed attempt atomically in the DB (parallel guesses from several IPs cannot overwrite each other's
 * count) and locks the account once the count reaches the limit.
 */
async function recordFailure(userId: string): Promise<{ lockedUntil: Date | null }> {
  const db = getDb();
  const { failedAttempts } = await db.user.update({
    where: { id: userId }, data: { failedAttempts: { increment: 1 } }, select: { failedAttempts: true },
  });
  const next = afterFailure(failedAttempts - 1);
  if (!next.lockedUntil) return { lockedUntil: null };
  await db.user.updateMany({ where: { id: userId, failedAttempts: { gte: failedAttempts } }, data: next });
  return { lockedUntil: next.lockedUntil };
}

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
    const next = await recordFailure(user.id);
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

const changeSchema = z.object({ currentPassword: z.string().max(200), newPassword: z.string().max(200) }).strict();

/**
 * Staff changes their own password (forced after an ADMIN set it — user.mustChangePassword — or self-service).
 *  - wrong current password counts towards the same lockout as login (failedAttempts / lockedUntil → 423)
 *  - new password: checkPasswordRules + must differ from the current one
 *  - on success: new hash, mustChangePassword cleared, lockout reset, EVERY session of the user is revoked and a fresh
 *    session is issued for this device (the caller sets the cookie) — other devices are logged out. Audited.
 */
export async function changeOwnPassword(me: SessionUser, body: unknown, ip: string, ua: string | null) {
  const input = changeSchema.parse(body);
  const db = getDb();
  const user = await db.user.findUnique({ where: { id: me.id } });
  if (!user || user.status !== "ACTIVE") throw unauthorized();
  if (user.role === "CUSTOMER" || !user.passwordHash)
    throw new ApiError(400, "NO_PASSWORD", "이 계정은 비밀번호를 쓰지 않습니다.");
  if (isLocked(user.lockedUntil)) throw LOCKED(user.lockedUntil!);
  if (!input.currentPassword || !(await verifySecret(user.passwordHash, input.currentPassword))) {
    const next = await recordFailure(user.id);
    await writeAudit(db, { actor: { id: user.id, role: user.role }, action: "auth.password_change_failed", targetType: "user", targetId: user.id, ip, after: { locked: !!next.lockedUntil } });
    if (next.lockedUntil) throw LOCKED(next.lockedUntil);
    throw new ApiError(400, "WRONG_CURRENT_PASSWORD", "지금 비밀번호가 맞지 않습니다.");
  }
  const rule = checkPasswordRules(input.newPassword, user.email);
  if (!rule.ok) throw new ApiError(400, rule.code, rule.message);
  if (input.newPassword === input.currentPassword)
    throw new ApiError(400, "PASSWORD_SAME", "새 비밀번호는 지금 비밀번호와 달라야 합니다.");
  const passwordHash = await hashSecret(input.newPassword);
  const session = await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { passwordHash, mustChangePassword: false, failedAttempts: 0, lockedUntil: null } });
    const revoked = await tx.session.deleteMany({ where: { userId: user.id } });
    const s = await createSession(user.id, user.role, ip, ua, tx);
    await writeAudit(tx, {
      actor: { id: user.id, role: user.role }, action: "auth.password_change", targetType: "user", targetId: user.id, ip,
      before: { mustChangePassword: user.mustChangePassword }, after: { mustChangePassword: false, sessionsRevoked: revoked.count },
    });
    return s;
  });
  return { user: { ...user, passwordHash, mustChangePassword: false, failedAttempts: 0, lockedUntil: null }, ...session };
}

const pinChangeSchema = z.object({ currentPin: z.string().max(12), newPin: z.string().max(12) }).strict();

/**
 * Customer changes their own PIN (forced while user.mustChangePin — PIN set before the 6-digit rule — or self-service).
 * Same safeguards as the staff password change:
 *  - wrong current PIN counts towards the login lockout (failedAttempts / lockedUntil → 423)
 *  - new PIN: checkPinRules (exactly 6 digits, not trivial) + must differ from the current one
 *  - on success: new hash, mustChangePin cleared, lockout reset, EVERY session of the customer is revoked and a fresh
 *    session is issued for this device (the caller sets the cookie). Audited (no PIN in the log).
 */
export async function changeOwnPin(me: SessionUser, body: unknown, ip: string, ua: string | null) {
  const input = pinChangeSchema.parse(body);
  const db = getDb();
  const user = await db.user.findUnique({ where: { id: me.id } });
  if (!user || user.status !== "ACTIVE") throw unauthorized();
  if (user.role !== "CUSTOMER" || !user.pinHash) throw new ApiError(400, "NO_PIN", "이 계정은 PIN을 쓰지 않습니다.");
  if (isLocked(user.lockedUntil)) throw LOCKED(user.lockedUntil!);
  if (!input.currentPin || !(await verifySecret(user.pinHash, input.currentPin))) {
    const next = await recordFailure(user.id);
    await writeAudit(db, { actor: { id: user.id, role: user.role }, action: "auth.pin_change_failed", targetType: "user", targetId: user.id, ip, after: { locked: !!next.lockedUntil } });
    if (next.lockedUntil) throw LOCKED(next.lockedUntil);
    throw new ApiError(400, "WRONG_CURRENT_PIN", "지금 PIN이 맞지 않습니다.");
  }
  const rule = checkPinRules(input.newPin);
  if (!rule.ok) throw new ApiError(400, rule.code, rule.message);
  if (input.newPin === input.currentPin) throw new ApiError(400, "PIN_SAME", "새 PIN은 지금 PIN과 달라야 합니다.");
  const pinHash = await hashSecret(input.newPin);
  const session = await db.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data: { pinHash, mustChangePin: false, failedAttempts: 0, lockedUntil: null } });
    const revoked = await tx.session.deleteMany({ where: { userId: user.id } });
    const s = await createSession(user.id, user.role, ip, ua, tx);
    await writeAudit(tx, {
      actor: { id: user.id, role: user.role }, action: "auth.pin_change", targetType: "user", targetId: user.id, ip,
      before: { mustChangePin: user.mustChangePin }, after: { mustChangePin: false, sessionsRevoked: revoked.count },
    });
    return s;
  });
  return { user: { ...user, pinHash, mustChangePin: false, failedAttempts: 0, lockedUntil: null }, ...session };
}
