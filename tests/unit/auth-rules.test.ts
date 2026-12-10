import { afterEach, describe, expect, it } from "vitest";
import { checkPasswordRules, checkPinRules, hashSecret, verifySecret } from "@/server/auth/password";
import { afterFailure, isLocked } from "@/server/auth/lockout";
import { _resetRateLimits, rateLimit } from "@/server/auth/rate-limit";
import { hashToken, newToken } from "@/server/auth/session";
import { AUTH } from "@/server/config";

describe("PIN rules", () => {
  it("new PINs: exactly 6 digits that are not trivial (owner decision 2026-12-10)", () => {
    expect(AUTH.PIN_LENGTH).toBe(6);
    for (const p of ["258014", "135790", "246813", "112358", "902100"]) expect(checkPinRules(p).ok).toBe(true);
  });
  it("rejects wrong format — 4 and 5 digit PINs are no longer accepted for new PINs", () => {
    for (const p of ["2580", "13579", "90210", "123", "1234567", "12a456", "", " 258014", "258014 ", 258014, null]) {
      const r = checkPinRules(p as unknown);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe("PIN_FORMAT");
    }
  });
  it("rejects all-same and straight runs", () => {
    for (const p of ["000000", "111111", "999999", "123456", "654321", "234567", "456789", "987654", "012345", "543210"]) {
      const r = checkPinRules(p);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe("PIN_WEAK");
    }
  });
});

describe("password rules", () => {
  it("length, letters+digits, no email local part", () => {
    expect(checkPasswordRules("m15-dev-2026!", "admin@m15.local").ok).toBe(true);
    expect(checkPasswordRules("short1", null).ok).toBe(false);
    expect(checkPasswordRules("onlyletterslong", null).ok).toBe(false);
    expect(checkPasswordRules("1234567890123", null).ok).toBe(false);
    expect(checkPasswordRules("x".repeat(129) + "1", null).ok).toBe(false);
    const r = checkPasswordRules("broker1-secret-99", "broker1@m15.local");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("PASSWORD_CONTAINS_EMAIL");
    expect(checkPasswordRules(undefined).ok).toBe(false);
  });
});

describe("hashing", () => {
  it("argon2 round trip; bad hash returns false", async () => {
    const h = await hashSecret("2580");
    expect(h.startsWith("$argon2id$")).toBe(true);
    expect(await verifySecret(h, "2580")).toBe(true);
    expect(await verifySecret(h, "2581")).toBe(false);
    expect(await verifySecret("not-a-hash", "x")).toBe(false);
  });
  it("session tokens are random and only the sha256 is stored", () => {
    const a = newToken();
    const b = newToken();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(43);
    expect(hashToken(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(a)).not.toContain(a);
  });
});

describe("lockout", () => {
  it(`locks on the ${AUTH.LOCKOUT_MAX_ATTEMPTS}th failure for ${AUTH.LOCKOUT_MINUTES} minutes`, () => {
    const now = new Date("2026-12-01T00:00:00Z");
    let s = { failedAttempts: 0, lockedUntil: null as Date | null };
    for (let i = 1; i < AUTH.LOCKOUT_MAX_ATTEMPTS; i++) {
      s = afterFailure(s.failedAttempts, now);
      expect(s.lockedUntil).toBeNull();
      expect(s.failedAttempts).toBe(i);
    }
    s = afterFailure(s.failedAttempts, now);
    expect(s.lockedUntil!.getTime() - now.getTime()).toBe(AUTH.LOCKOUT_MINUTES * 60_000);
    expect(isLocked(s.lockedUntil, now)).toBe(true);
    expect(isLocked(s.lockedUntil, new Date(now.getTime() + AUTH.LOCKOUT_MINUTES * 60_000 + 1))).toBe(false);
    expect(isLocked(null, now)).toBe(false);
  });
  it("config values", () => {
    expect(AUTH.LOCKOUT_MAX_ATTEMPTS).toBe(5);
    expect(AUTH.LOCKOUT_MINUTES).toBe(15);
  });
});

describe("rate limit", () => {
  afterEach(() => _resetRateLimits());
  it("blocks after max within window and resets after it", () => {
    const lim = { windowMs: 1000, max: 3 };
    const t = 1_000_000;
    expect(rateLimit("k", lim, t).ok).toBe(true);
    expect(rateLimit("k", lim, t).ok).toBe(true);
    expect(rateLimit("k", lim, t).ok).toBe(true);
    const r = rateLimit("k", lim, t + 10);
    expect(r.ok).toBe(false);
    expect(r.retryAfterSec).toBe(1);
    expect(rateLimit("other", lim, t).ok).toBe(true);
    expect(rateLimit("k", lim, t + 1001).ok).toBe(true);
  });
});
