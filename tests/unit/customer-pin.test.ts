/**
 * Customer PIN = 6 digits (owner decision 2026-12-10) — pure parts (no database):
 *  - shared lengths (src/lib/pin-rules.ts) are the server's (AUTH) and the screen's
 *  - login still accepts the older 4–6 digit PINs; new PINs exactly 6
 *  - the API gate (src/server/http.ts): a customer whose PIN predates the rule (mustChangePin) gets 403
 *    PIN_CHANGE_REQUIRED on every authenticated route except the PIN-change route; open routes (me / logout) still work
 *  - the dictionaries say 6 digits and have every PIN-change string in both languages
 * The DB flow (migration flag, login with an old PIN, change, sessions, audit) is in customer-pin-db.test.ts.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionUser } from "@/server/auth/session";
import zh from "@/i18n/zh-CN.json";
import ko from "@/i18n/ko.json";

vi.mock("next/server", async (orig) => {
  const m = await orig<typeof import("next/server")>();
  return { ...m, connection: async () => {} };
});

let current: SessionUser | null = null;
vi.mock("@/server/auth/session", async (orig) => ({
  ...(await orig<object>()),
  getSessionUser: async () => current,
}));

const customer = (over: Partial<SessionUser> = {}): SessionUser => ({
  id: "c1", role: "CUSTOMER", officeId: null, storeId: null, agencyId: null, partnerId: null, name: null, nickname: "王",
  email: null, wechatId: "wx_c1", mustChangePassword: false, mustChangePin: false, sessionId: "s1", ...over,
});
const req = () => new NextRequest("http://localhost/api/x", { method: "GET" });
const rctx = { params: Promise.resolve({}) };

describe("PIN lengths shared by server and screen", () => {
  it("AUTH uses src/lib/pin-rules.ts; new = 6 digits, login = 4–6 digits", async () => {
    const lib = await import("@/lib/pin-rules");
    const { AUTH } = await import("@/server/config");
    expect([AUTH.PIN_LENGTH, AUTH.PIN_LOGIN_MIN]).toEqual([lib.PIN_LENGTH, lib.PIN_LOGIN_MIN]);
    expect(lib.PIN_LENGTH).toBe(6);
    expect(lib.isNewPinFormat("258014")).toBe(true);
    for (const p of ["2580", "25801", "2580145", "25801a", ""]) expect(lib.isNewPinFormat(p)).toBe(false);
    for (const p of ["2580", "25801", "258014"]) expect(lib.isLoginPinFormat(p)).toBe(true);
    for (const p of ["258", "2580145", "abcd"]) expect(lib.isLoginPinFormat(p)).toBe(false);
  });
});

describe("API gate for customers with an old PIN", () => {
  beforeEach(() => {
    current = null;
  });

  it("authed routes answer 403 PIN_CHANGE_REQUIRED; handler not called", async () => {
    const { authed, json } = await import("@/server/http");
    const handler = vi.fn(async () => json({ ok: true }));
    current = customer({ mustChangePin: true });
    for (const r of [authed({}, handler), authed({ action: "me:favorites" }, handler)]) {
      const res = await r(req(), rctx);
      expect(res.status).toBe(403);
      expect((await res.json()).error.code).toBe("PIN_CHANGE_REQUIRED");
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it("the PIN-change route (allowPendingPinChange) and open routes still work; the password exemption does not open it", async () => {
    const { authed, open, json } = await import("@/server/http");
    current = customer({ mustChangePin: true });
    expect((await authed({ allowPendingPinChange: true }, async () => json({ ok: true }))(req(), rctx)).status).toBe(200);
    expect((await authed({ allowPendingPasswordChange: true }, async () => json({ ok: true }))(req(), rctx)).status).toBe(403);
    expect((await open(async ({ user: u }) => json({ id: u?.id }))(req(), rctx)).status).toBe(200);
  });

  it("customers without the flag are not affected", async () => {
    const { authed, json } = await import("@/server/http");
    current = customer();
    expect((await authed({}, async () => json({ ok: true }))(req(), rctx)).status).toBe(200);
  });

  it("selfView exposes mustChangePin for customers only", async () => {
    const { selfView } = await import("@/server/auth/view");
    const base = { id: "u", name: null, nickname: null, email: null, wechatId: null, phone: null, officeId: null, storeId: null, agencyId: null, partnerId: null, mustChangePassword: false };
    expect(selfView({ ...base, role: "CUSTOMER", mustChangePin: true }).mustChangePin).toBe(true);
    expect(selfView({ ...base, role: "BROKER", mustChangePin: true }).mustChangePin).toBe(false);
  });
});

describe("customer texts", () => {
  const keys = [
    "auth.pinHint", "err.PIN_FORMAT", "auth.pinCurrent", "auth.pinNew", "auth.pinNew2", "auth.pinChangeOpen", "auth.pinChangeTitle",
    "auth.pinChangeForced", "auth.pinChangeSubmit", "auth.pinChanged", "auth.cancel", "err.WRONG_CURRENT_PIN", "err.PIN_SAME", "err.PIN_MISMATCH",
  ] as const;
  it("both dictionaries have every PIN string; hint / format error / forced notice say 6 digits", () => {
    const d = { zh: zh as Record<string, string>, ko: ko as Record<string, string> };
    for (const k of keys) {
      expect(d.zh[k], k).toBeTruthy();
      expect(d.ko[k], k).toBeTruthy();
    }
    expect(d.zh["auth.pinHint"]).toContain("6 位");
    expect(d.zh["err.PIN_FORMAT"]).toContain("6 位");
    expect(d.zh["auth.pinChangeForced"]).toContain("6 位");
    expect(d.ko["auth.pinHint"]).toContain("6자리");
    expect(d.ko["err.PIN_FORMAT"]).toContain("6자리");
    for (const t of [d.zh["auth.pinHint"], d.ko["auth.pinHint"], d.zh["err.PIN_FORMAT"], d.ko["err.PIN_FORMAT"]]) expect(t).not.toMatch(/4[–-]6/);
  });
});
