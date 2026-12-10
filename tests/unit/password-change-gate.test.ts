/**
 * First-login password change — pure parts (no database):
 *  - the shared password rules (src/lib/password-rules.ts) are the ones the server uses
 *  - the API gate in src/server/http.ts: a session whose user must change the operator-set password gets
 *    403 PASSWORD_CHANGE_REQUIRED on every authenticated route except the change-password route; open routes
 *    (me / logout / public) are not gated; users without the flag are not affected.
 * The DB-backed flow (create/reset sets the flag, change clears it, sessions, audit) is in password-change-db.test.ts.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionUser } from "@/server/auth/session";

vi.mock("next/server", async (orig) => {
  const m = await orig<typeof import("next/server")>();
  return { ...m, connection: async () => {} };
});

let current: SessionUser | null = null;
vi.mock("@/server/auth/session", async (orig) => ({
  ...(await orig<object>()),
  getSessionUser: async () => current,
}));

const user = (over: Partial<SessionUser> = {}): SessionUser => ({
  id: "u1", role: "BROKER", officeId: "o1", storeId: null, agencyId: null, partnerId: null, name: "중개사", nickname: null,
  email: "broker@x.test", wechatId: null, mustChangePassword: false, mustChangePin: false, sessionId: "s1", ...over,
});
const req = () => new NextRequest("http://localhost/api/x", { method: "GET" });
const rctx = { params: Promise.resolve({}) };

describe("password rules shared with the screen", () => {
  it("server re-export is the same function; rules listed for the screen", async () => {
    const lib = await import("@/lib/password-rules");
    const srv = await import("@/server/auth/password");
    expect(srv.checkPasswordRules).toBe(lib.checkPasswordRules);
    expect(lib.PASSWORD_RULES_KO.length).toBeGreaterThanOrEqual(3);
    const { AUTH } = await import("@/server/config");
    expect([AUTH.PASSWORD_MIN, AUTH.PASSWORD_MAX]).toEqual([lib.PASSWORD_MIN, lib.PASSWORD_MAX]);
    expect(lib.checkPasswordRules("short1").ok).toBe(false);
    expect(lib.checkPasswordRules("Abcdefgh12").ok).toBe(true);
  });
});

describe("API gate (src/server/http.ts)", () => {
  beforeEach(() => {
    current = null;
  });

  it("authed route: 403 PASSWORD_CHANGE_REQUIRED (Korean message) while the flag is set; handler not called", async () => {
    const { authed, json } = await import("@/server/http");
    const handler = vi.fn(async () => json({ ok: true }));
    const r1 = authed({}, handler);
    const r2 = authed({ action: "listing:read" }, handler);
    current = user({ mustChangePassword: true });
    for (const r of [r1, r2]) {
      const res = await r(req(), rctx);
      expect(res.status).toBe(403);
      const body = await res.json();
      expect(body.error.code).toBe("PASSWORD_CHANGE_REQUIRED");
      expect(body.error.message).toMatch(/비밀번호/);
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it("the change-password route (allowPendingPasswordChange) and open routes still work while the flag is set", async () => {
    const { authed, open, json } = await import("@/server/http");
    current = user({ mustChangePassword: true });
    const change = authed({ allowPendingPasswordChange: true }, async () => json({ ok: true }));
    expect((await change(req(), rctx)).status).toBe(200);
    const me = open(async ({ user: u }) => json({ id: u?.id }));
    expect((await me(req(), rctx)).status).toBe(200);
  });

  it("users without the flag (e.g. the existing ADMIN) are not affected", async () => {
    const { authed, json } = await import("@/server/http");
    current = user({ role: "ADMIN", officeId: null, mustChangePassword: false });
    const r = authed({ action: "user:manage" }, async () => json({ ok: true }));
    expect((await r(req(), rctx)).status).toBe(200);
    current = null;
    expect((await r(req(), rctx)).status).toBe(401);
  });
});
