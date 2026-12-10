import { createHash, randomBytes } from "node:crypto";
import type { NextRequest, NextResponse } from "next/server";
import { AUTH, COOKIES, secureCookies } from "../config";
import { getDb, type Role, type Tx } from "../db";

export interface SessionUser {
  id: string;
  role: Role;
  officeId: string | null;
  storeId: string | null;
  agencyId: string | null;
  partnerId: string | null;
  name: string | null;
  nickname: string | null;
  email: string | null;
  wechatId: string | null;
  /** staff: password set by an ADMIN, not yet changed → only me / logout / change-password APIs (src/server/http.ts) */
  mustChangePassword: boolean;
  /** customer: PIN set before the 6-digit rule → only me / logout / PIN-change APIs (src/server/http.ts) */
  mustChangePin: boolean;
  sessionId: string;
}

/**
 * false when a BROKER's office / an AGENCY user's agency is deactivated (거래 중단). Such sessions are rejected even if
 * the account itself was somehow left ACTIVE (defence in depth; normally the account is suspended with the partner).
 */
export function partnerActiveOf(u: { role: Role; office?: { active: boolean } | null; agency?: { active: boolean } | null }): boolean {
  if (u.role === "BROKER" && u.office && !u.office.active) return false;
  if (u.role === "AGENCY" && u.agency && !u.agency.active) return false;
  return true;
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

export function sessionTtlMs(role: Role): number {
  return role === "CUSTOMER" ? AUTH.CUSTOMER_SESSION_DAYS * 86_400_000 : AUTH.STAFF_SESSION_HOURS * 3_600_000;
}

/** `db`: pass a transaction client to create the session atomically with other writes (password change). */
export async function createSession(userId: string, role: Role, ip: string | null, ua: string | null, db: Pick<Tx, "session"> = getDb()) {
  const token = newToken();
  const expiresAt = new Date(Date.now() + sessionTtlMs(role));
  await db.session.create({
    data: { tokenHash: hashToken(token), userId, expiresAt, ip, ua: ua?.slice(0, 300) ?? null },
  });
  return { token, expiresAt };
}

export function setSessionCookie(res: NextResponse, token: string, expiresAt: Date) {
  res.cookies.set(COOKIES.session, token, {
    httpOnly: true,
    secure: secureCookies(),
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}

export function clearSessionCookie(res: NextResponse) {
  res.cookies.set(COOKIES.session, "", { httpOnly: true, secure: secureCookies(), sameSite: "lax", path: "/", maxAge: 0 });
}

export async function getSessionUser(req: NextRequest): Promise<SessionUser | null> {
  const token = req.cookies.get(COOKIES.session)?.value;
  if (!token || token.length > 100) return null;
  const db = getDb();
  const s = await db.session.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { user: { include: { office: { select: { active: true } }, agency: { select: { active: true } } } } },
  });
  if (!s) return null;
  const now = Date.now();
  // 거래 중단 (src/server/partner-status.ts): accounts are suspended with the partner; the partner check is a second lock
  if (s.expiresAt.getTime() <= now || s.user.status !== "ACTIVE" || !partnerActiveOf(s.user)) {
    if (s.expiresAt.getTime() <= now) await db.session.delete({ where: { id: s.id } }).catch(() => {});
    return null;
  }
  if (now - s.lastSeenAt.getTime() > AUTH.SESSION_TOUCH_MINUTES * 60_000) {
    await db.session.update({ where: { id: s.id }, data: { lastSeenAt: new Date(now) } }).catch(() => {});
  }
  const u = s.user;
  return {
    id: u.id, role: u.role, officeId: u.officeId, storeId: u.storeId, agencyId: u.agencyId, partnerId: u.partnerId,
    name: u.name, nickname: u.nickname, email: u.email, wechatId: u.wechatId,
    mustChangePassword: u.role !== "CUSTOMER" && u.mustChangePassword, mustChangePin: u.role === "CUSTOMER" && u.mustChangePin, sessionId: s.id,
  };
}

export async function destroySession(req: NextRequest) {
  const token = req.cookies.get(COOKIES.session)?.value;
  if (!token) return;
  await getDb().session.deleteMany({ where: { tokenHash: hashToken(token) } });
}
