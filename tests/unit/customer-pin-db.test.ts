/**
 * Customer PIN = 6 digits (owner decision 2026-12-10), through the real route handlers:
 *  - the migration flags every existing customer with a PIN (users.must_change_pin); staff are never flagged
 *  - registration: exactly 6 digits, no trivial PINs (000000 / 123456); new customers are not flagged
 *  - a flagged customer logs in with the OLD (4-digit) PIN; login + me expose mustChangePin; 我的 APIs answer
 *    403 PIN_CHANGE_REQUIRED; logout works
 *  - POST /api/auth/customer/pin: wrong current PIN counts towards the lockout, new PIN rules, "not the same", clears
 *    the flag, revokes every session, issues a fresh one, audited; afterwards the old PIN no longer works
 * Skipped unless M15_TEST_DATABASE_URL points at a freshly MIGRATED throwaway database (seed not needed).
 * NOT idempotent: use a new database each run.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest, type NextResponse } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", async (orig) => {
  const m = await orig<typeof import("next/server")>();
  return { ...m, connection: async () => {} };
});

const URL = process.env.M15_TEST_DATABASE_URL;
const d = URL ? describe : describe.skip;
if (URL) process.env.DATABASE_URL = URL;

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

const OLD_PIN = "2580";
const NEW_PIN = "582014";

d("customer 6-digit PIN — DB + routes", () => {
  let db: ReturnType<typeof import("@/server/db")["getDb"]>;
  let cookieName = "";
  let R: {
    login: { POST: Handler };
    register: { POST: Handler };
    pin: { POST: Handler };
    me: { GET: Handler };
    logout: { POST: Handler };
    favorites: { GET: Handler };
    password: { POST: Handler };
  };
  let oldId = "";
  let staffId = "";

  async function call(h: Handler, opts: { token?: string; body?: unknown; method?: string } = {}) {
    const headers: Record<string, string> = { "x-forwarded-for": "10.0.0.2" };
    if (opts.token) headers.cookie = `${cookieName}=${opts.token}`;
    if (opts.body !== undefined) headers["content-type"] = "application/json";
    const req = new NextRequest("http://localhost/api/x", {
      method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const res = (await h(req, { params: Promise.resolve({}) })) as NextResponse;
    const j = await res.json();
    return { status: res.status, data: j.data, error: j.error as { code: string; message: string } | undefined, token: res.cookies.get(cookieName)?.value };
  }
  const login = (wechatId: string, pin: string) => call(R.login.POST, { body: { wechatId, pin } });
  const changePin = (token: string, currentPin: string, newPin: string) => call(R.pin.POST, { token, body: { currentPin, newPin } });
  const me = async (token: string) => (await call(R.me.GET, { token })).data.user as { id: string; mustChangePin: boolean } | null;
  const flag = async (id: string) => (await db.user.findUniqueOrThrow({ where: { id } })).mustChangePin;

  beforeAll(async () => {
    db = (await import("@/server/db")).getDb();
    cookieName = (await import("@/server/config")).COOKIES.session;
    R = {
      login: await import("@/app/api/auth/customer/login/route"),
      register: await import("@/app/api/auth/customer/register/route"),
      pin: await import("@/app/api/auth/customer/pin/route"),
      me: await import("@/app/api/auth/me/route"),
      logout: await import("@/app/api/auth/logout/route"),
      favorites: await import("@/app/api/me/favorites/route"),
      password: await import("@/app/api/auth/password/route"),
    } as unknown as typeof R;
    const { hashSecret } = await import("@/server/auth/password");
    // a customer registered before the 6-digit rule (4-digit PIN) and a staff account
    const c = await db.user.create({ data: { role: "CUSTOMER", wechatId: "wx_old_pin", nickname: "老客户", pinHash: await hashSecret(OLD_PIN) } });
    oldId = c.id;
    const s = await db.user.create({ data: { role: "INTERPRETER", email: "interp@pin.test", name: "통역원", passwordHash: await hashSecret("Some-pass-2026"), pinHash: null } });
    staffId = s.id;
  });
  beforeEach(async () => {
    (await import("@/server/auth/rate-limit"))._resetRateLimits();
  });
  afterAll(async () => {
    await db?.$disconnect();
  });

  it("the migration's UPDATE flags existing customers with a PIN, never staff", async () => {
    const sql = readFileSync(join(process.cwd(), "prisma/migrations/20261222120000_pin6_consent_v3_rent_min_months/migration.sql"), "utf8");
    const update = sql.split("\n").find((l) => l.startsWith("UPDATE \"users\" SET \"must_change_pin\" = true"));
    expect(update).toBeTruthy();
    expect(await flag(oldId)).toBe(false); // created after the migration ran → re-run its UPDATE
    await db.$executeRawUnsafe(update!);
    expect(await flag(oldId)).toBe(true);
    expect(await flag(staffId)).toBe(false);
  });

  it("registration: exactly 6 digits, no trivial PIN; a new customer is not flagged", async () => {
    for (const [pin, code] of [["2580", "PIN_FORMAT"], ["25801", "PIN_FORMAT"], ["2580145", "PIN_FORMAT"], ["000000", "PIN_WEAK"], ["123456", "PIN_WEAK"], ["654321", "PIN_WEAK"]] as const) {
      const r = await call(R.register.POST, { body: { wechatId: "wx_new_pin", nickname: "新客户", pin } });
      expect(r.status, pin).toBe(400);
      expect(r.error?.code, pin).toBe(code);
    }
    const ok = await call(R.register.POST, { body: { wechatId: "wx_new_pin", nickname: "新客户", pin: "258014" } });
    expect(ok.status).toBe(201);
    expect(ok.data.user.mustChangePin).toBe(false);
    expect((await call(R.favorites.GET, { token: ok.token })).status).not.toBe(403);
  });

  it("flagged customer: logs in with the old 4-digit PIN, me shows the flag, 我的 APIs are closed, logout works", async () => {
    const r = await login("wx_old_pin", OLD_PIN);
    expect(r.status).toBe(200);
    expect(r.data.user.mustChangePin).toBe(true);
    const t = r.token!;
    expect(await me(t)).toMatchObject({ id: oldId, mustChangePin: true });
    const gated = await call(R.favorites.GET, { token: t });
    expect(gated.status).toBe(403);
    expect(gated.error?.code).toBe("PIN_CHANGE_REQUIRED");
    // the staff password route is not an escape hatch
    expect((await call(R.password.POST, { token: t, body: { currentPassword: "x", newPassword: "y" } })).error?.code).toBe("PIN_CHANGE_REQUIRED");
    expect((await call(R.logout.POST, { token: t, body: {} })).status).toBe(200);
    expect(await me(t)).toBeNull();
  });

  it("PIN change refuses a wrong current PIN (counted, audited), a 4-digit or trivial new PIN, and the same PIN", async () => {
    const t = (await login("wx_old_pin", OLD_PIN)).token!;
    const wrong = await changePin(t, "9999", NEW_PIN);
    expect(wrong.status).toBe(400);
    expect(wrong.error?.code).toBe("WRONG_CURRENT_PIN");
    expect((await db.user.findUniqueOrThrow({ where: { id: oldId } })).failedAttempts).toBe(1);
    expect(await db.auditLog.count({ where: { action: "auth.pin_change_failed", targetId: oldId } })).toBe(1);
    for (const [pin, code] of [["2581", "PIN_FORMAT"], ["111111", "PIN_WEAK"], ["123456", "PIN_WEAK"]] as const) {
      const r = await changePin(t, OLD_PIN, pin);
      expect(r.status, pin).toBe(400);
      expect(r.error?.code, pin).toBe(code);
    }
    expect(await flag(oldId)).toBe(true);
  });

  it("PIN change: clears the flag, revokes every session, issues a fresh one, audited; old PIN stops working", async () => {
    const other = (await login("wx_old_pin", OLD_PIN)).token!;
    const t = (await login("wx_old_pin", OLD_PIN)).token!;
    const r = await changePin(t, OLD_PIN, NEW_PIN);
    expect(r.status).toBe(200);
    expect(r.data.user.mustChangePin).toBe(false);
    expect(r.token).toBeTruthy();
    expect(r.token).not.toBe(t);
    expect(await flag(oldId)).toBe(false);
    expect(await me(t)).toBeNull();
    expect(await me(other)).toBeNull();
    expect(await me(r.token!)).toMatchObject({ id: oldId, mustChangePin: false });
    expect((await call(R.favorites.GET, { token: r.token })).status).not.toBe(403);
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "auth.pin_change", targetId: oldId } });
    expect(audit.after).toMatchObject({ mustChangePin: false });
    expect(JSON.stringify([audit.before, audit.after])).not.toContain(NEW_PIN);
    expect((await login("wx_old_pin", OLD_PIN)).status).toBe(401);
    expect((await login("wx_old_pin", NEW_PIN)).status).toBe(200);
    // self-service change later: the same PIN is refused
    const t2 = (await login("wx_old_pin", NEW_PIN)).token!;
    expect((await changePin(t2, NEW_PIN, NEW_PIN)).error?.code).toBe("PIN_SAME");
  });

  it("staff accounts have no PIN to change", async () => {
    const { createSession } = await import("@/server/auth/session");
    const s = await createSession(staffId, "INTERPRETER", null, null);
    // staff may be gated by their own first-login password change; either way the PIN route never changes anything
    const r = await changePin(s.token, "1234", "582014");
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(["NO_PIN", "PASSWORD_CHANGE_REQUIRED"]).toContain(r.error?.code);
  });
});
