/**
 * First-login password change for staff accounts, through the real route handlers:
 *  ADMIN create / reset of another user's password sets users.must_change_password → login + me expose it →
 *  every other staff API answers 403 PASSWORD_CHANGE_REQUIRED (me / logout / change still work) → the change
 *  (POST /api/auth/password) checks the current password (login lockout), the rules and "not the same", clears the
 *  flag, revokes every session and issues a fresh one, and is audited. The existing ADMIN is never flagged.
 * Skipped unless M15_TEST_DATABASE_URL points at a freshly MIGRATED throwaway database (seed not needed):
 *   createdb m15_test_pw && DATABASE_URL=…/m15_test_pw npx prisma migrate deploy
 *   M15_TEST_DATABASE_URL=…/m15_test_pw npx vitest run tests/unit/password-change-db.test.ts
 * NOT idempotent: use a new database each run.
 */
import { NextRequest, type NextResponse } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", async (orig) => {
  const m = await orig<typeof import("next/server")>();
  return { ...m, connection: async () => {} };
});

const URL = process.env.M15_TEST_DATABASE_URL;
const d = URL ? describe : describe.skip;
if (URL) process.env.DATABASE_URL = URL;

const ADMIN_PW = "Admin-pass-2026";
const FIRST_PW = "Temp-pass-2026";
const NEW_PW = "Mine-secret-77";

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

d("first-login password change — DB + routes", () => {
  let db: ReturnType<typeof import("@/server/db")["getDb"]>;
  let cookieName = "";
  let R: {
    login: { POST: Handler };
    me: { GET: Handler };
    logout: { POST: Handler };
    password: { POST: Handler };
    users: { GET: Handler; POST: Handler };
    user: { PATCH: Handler };
    listings: { GET: Handler };
  };
  let adminId = "";
  let adminToken = "";
  let staffId = "";
  const staffEmail = "interp1@pw.test";

  async function call(h: Handler, opts: { token?: string; body?: unknown; method?: string; params?: Record<string, string> } = {}) {
    const headers: Record<string, string> = { "x-forwarded-for": "10.0.0.1" };
    if (opts.token) headers.cookie = `${cookieName}=${opts.token}`;
    if (opts.body !== undefined) headers["content-type"] = "application/json";
    const req = new NextRequest("http://localhost/api/x", {
      method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const res = (await h(req, { params: Promise.resolve(opts.params ?? {}) })) as NextResponse;
    const j = await res.json();
    return { status: res.status, data: j.data, error: j.error as { code: string; message: string } | undefined, token: res.cookies.get(cookieName)?.value };
  }
  const login = (email: string, password: string) => call(R.login.POST, { body: { email, password } });
  const me = async (token: string) => (await call(R.me.GET, { token })).data.user as { id: string; mustChangePassword: boolean } | null;
  const change = (token: string, currentPassword: string, newPassword: string) => call(R.password.POST, { token, body: { currentPassword, newPassword } });
  const flag = async (id: string) => (await db.user.findUniqueOrThrow({ where: { id } })).mustChangePassword;

  beforeAll(async () => {
    db = (await import("@/server/db")).getDb();
    cookieName = (await import("@/server/config")).COOKIES.session;
    R = {
      login: await import("@/app/api/auth/login/route"),
      me: await import("@/app/api/auth/me/route"),
      logout: await import("@/app/api/auth/logout/route"),
      password: await import("@/app/api/auth/password/route"),
      users: await import("@/app/api/admin/users/route"),
      user: await import("@/app/api/admin/users/[id]/route"),
      listings: await import("@/app/api/listings/route"),
    } as unknown as typeof R;
    const { hashSecret } = await import("@/server/auth/password");
    // the existing ADMIN (created before this feature → default false)
    const a = await db.user.create({ data: { role: "ADMIN", email: "owner@pw.test", name: "운영자", passwordHash: await hashSecret(ADMIN_PW) } });
    adminId = a.id;
  });
  beforeEach(async () => {
    (await import("@/server/auth/rate-limit"))._resetRateLimits();
  });
  afterAll(async () => {
    await db?.$disconnect();
  });

  it("the existing ADMIN is not flagged: login / me / admin APIs work as before", async () => {
    expect(await flag(adminId)).toBe(false);
    const r = await login("owner@pw.test", ADMIN_PW);
    expect(r.status).toBe(200);
    expect(r.data.user.mustChangePassword).toBe(false);
    adminToken = r.token!;
    expect((await me(adminToken))?.mustChangePassword).toBe(false);
    expect((await call(R.users.GET, { token: adminToken })).status).toBe(200);
  });

  it("ADMIN creating a staff account sets the flag (audited create)", async () => {
    const r = await call(R.users.POST, { token: adminToken, body: { role: "INTERPRETER", email: staffEmail, name: "통역원", password: FIRST_PW } });
    expect(r.status).toBe(201);
    expect(r.data.mustChangePassword).toBe(true);
    staffId = r.data.id;
    expect(await flag(staffId)).toBe(true);
    expect(await db.auditLog.count({ where: { action: "user.create", targetId: staffId } })).toBe(1);
  });

  it("while flagged: login + me expose it, other staff APIs answer 403 PASSWORD_CHANGE_REQUIRED, logout still works", async () => {
    const r = await login(staffEmail, FIRST_PW);
    expect(r.status).toBe(200);
    expect(r.data.user.mustChangePassword).toBe(true);
    const t = r.token!;
    expect(await me(t)).toMatchObject({ id: staffId, mustChangePassword: true });
    const gated = await call(R.listings.GET, { token: t });
    expect(gated.status).toBe(403);
    expect(gated.error?.code).toBe("PASSWORD_CHANGE_REQUIRED");
    expect(gated.error?.message).toMatch(/비밀번호/);
    // a route the role has no permission for is still refused (gate first, then RBAC — never 200)
    expect((await call(R.users.GET, { token: t })).status).toBe(403);
    // logout works while flagged
    expect((await call(R.logout.POST, { token: t, body: {} })).status).toBe(200);
    expect(await me(t)).toBeNull();
  });

  it("change is refused for a wrong current password (counts towards lockout), a weak new password, and the same password", async () => {
    const t = (await login(staffEmail, FIRST_PW)).token!;
    const wrong = await change(t, "Not-the-pass-1", NEW_PW);
    expect(wrong.status).toBe(400);
    expect(wrong.error?.code).toBe("WRONG_CURRENT_PASSWORD");
    expect((await db.user.findUniqueOrThrow({ where: { id: staffId } })).failedAttempts).toBe(1);
    expect(await db.auditLog.count({ where: { action: "auth.password_change_failed", targetId: staffId } })).toBe(1);

    for (const [pw, code] of [["short1", "PASSWORD_LENGTH"], ["onlyletterslonger", "PASSWORD_WEAK"], ["interp1-secret-9", "PASSWORD_CONTAINS_EMAIL"]] as const) {
      const r = await change(t, FIRST_PW, pw);
      expect(r.status).toBe(400);
      expect(r.error?.code).toBe(code);
    }
    const same = await change(t, FIRST_PW, FIRST_PW);
    expect(same.status).toBe(400);
    expect(same.error?.code).toBe("PASSWORD_SAME");
    expect(await flag(staffId)).toBe(true);
    // the session is still usable for me / change
    expect((await me(t))?.mustChangePassword).toBe(true);
  });

  it("successful change: flag cleared, other sessions revoked, a fresh session issued, gate open, audited", async () => {
    const other = (await login(staffEmail, FIRST_PW)).token!; // another device
    const t = (await login(staffEmail, FIRST_PW)).token!;
    const r = await change(t, FIRST_PW, NEW_PW);
    expect(r.status).toBe(200);
    expect(r.data.user.mustChangePassword).toBe(false);
    const fresh = r.token!;
    expect(fresh).toBeTruthy();
    expect(fresh).not.toBe(t);
    const u = await db.user.findUniqueOrThrow({ where: { id: staffId } });
    expect(u.mustChangePassword).toBe(false);
    expect(u.failedAttempts).toBe(0);
    // every old session is gone, only the fresh one remains
    expect(await me(other)).toBeNull();
    expect(await me(t)).toBeNull();
    expect(await db.session.count({ where: { userId: staffId } })).toBe(1);
    expect((await me(fresh))?.mustChangePassword).toBe(false);
    expect((await call(R.listings.GET, { token: fresh })).status).toBe(200);
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "auth.password_change", targetId: staffId } });
    expect(audit.actorId).toBe(staffId);
    expect(audit.after).toMatchObject({ mustChangePassword: false });
    // new password logs in, the old one does not
    expect((await login(staffEmail, FIRST_PW)).status).toBe(401);
    const again = await login(staffEmail, NEW_PW);
    expect(again.status).toBe(200);
    expect(again.data.user.mustChangePassword).toBe(false);
  });

  it("self-service change (not forced) works the same way and needs the current password", async () => {
    const t = (await login(staffEmail, NEW_PW)).token!;
    expect((await change(t, "Wrong-pass-123", "Another-pass-88")).error?.code).toBe("WRONG_CURRENT_PASSWORD");
    const r = await change(t, NEW_PW, "Another-pass-88");
    expect(r.status).toBe(200);
    expect(await flag(staffId)).toBe(false);
    expect((await login(staffEmail, "Another-pass-88")).status).toBe(200);
  });

  it("ADMIN reset of another user's password sets the flag again (and logs them out)", async () => {
    const t = (await login(staffEmail, "Another-pass-88")).token!;
    const r = await call(R.user.PATCH, { token: adminToken, method: "PATCH", body: { password: "Reset-pass-2027" }, params: { id: staffId } });
    expect(r.status).toBe(200);
    expect(r.data.mustChangePassword).toBe(true);
    expect(await flag(staffId)).toBe(true);
    expect(await me(t)).toBeNull();
    const l = await login(staffEmail, "Reset-pass-2027");
    expect(l.data.user.mustChangePassword).toBe(true);
    expect((await call(R.listings.GET, { token: l.token })).error?.code).toBe("PASSWORD_CHANGE_REQUIRED");
    // other edits (name) do not touch the flag
    await call(R.user.PATCH, { token: adminToken, method: "PATCH", body: { name: "통역원 김" }, params: { id: staffId } });
    expect(await flag(staffId)).toBe(true);
  });

  it("wrong current passwords lock the account like login (423 ACCOUNT_LOCKED)", async () => {
    const t = (await login(staffEmail, "Reset-pass-2027")).token!;
    let last = await change(t, "Nope-pass-0001", NEW_PW);
    for (let i = 0; i < 10 && last.status !== 423; i++) last = await change(t, "Nope-pass-0001", NEW_PW);
    expect(last.status).toBe(423);
    expect(last.error?.code).toBe("ACCOUNT_LOCKED");
    // locked: even the right current password is refused, and login is locked too
    expect((await change(t, "Reset-pass-2027", NEW_PW)).error?.code).toBe("ACCOUNT_LOCKED");
    expect((await login(staffEmail, "Reset-pass-2027")).status).toBe(423);
    expect(await flag(staffId)).toBe(true);
  });

  it("customers have no password to change; ADMIN resetting their own password is not forced; the ADMIN stays unflagged", async () => {
    const { createSession } = await import("@/server/auth/session");
    const c = await db.user.create({ data: { role: "CUSTOMER", wechatId: "wx_pw_test", nickname: "客", pinHash: "x" } });
    const cs = await createSession(c.id, "CUSTOMER", null, null);
    expect((await change(cs.token, "whatever-1", "Whatever-pass-2")).error?.code).toBe("NO_PASSWORD");
    expect((await me(cs.token))?.mustChangePassword).toBe(false);

    const r = await call(R.user.PATCH, { token: adminToken, method: "PATCH", body: { password: "Admin-pass-2027" }, params: { id: adminId } });
    expect(r.status).toBe(200);
    expect(await flag(adminId)).toBe(false);
    const l = await login("owner@pw.test", "Admin-pass-2027");
    expect(l.data.user.mustChangePassword).toBe(false);
    expect((await call(R.users.GET, { token: l.token })).status).toBe(200);
  });
});
