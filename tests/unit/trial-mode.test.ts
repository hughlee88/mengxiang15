/**
 * 시험 운영 (TRIAL_MODE) — no DB. Cookie flags / names, dev driver refusal without TRIAL_MODE, robots header, banner
 * keys, check:ready env checks, trial:demo refusal, admin bootstrap input validation.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { devDriversAllowed, isTrialMode, secureCookiesEnabled, sessionCookieName, trialModeIgnored, trialRobotsHeader } from "@/server/trial";

vi.mock("next/server", async (orig) => {
  const m = await orig<typeof import("next/server")>();
  return { ...m, after: () => {} };
});

const PROD = { NODE_ENV: "production" };
const TRIAL = { NODE_ENV: "production", TRIAL_MODE: "1" };

function setEnv(e: Record<string, string | undefined>) {
  vi.stubEnv("NODE_ENV", e.NODE_ENV ?? "test");
  vi.stubEnv("TRIAL_MODE", e.TRIAL_MODE ?? "");
}
afterEach(() => vi.unstubAllEnvs());

describe("trial flags (pure)", () => {
  it("TRIAL_MODE=1 only counts with NODE_ENV=production", () => {
    expect(isTrialMode(TRIAL)).toBe(true);
    expect(isTrialMode({ NODE_ENV: "development", TRIAL_MODE: "1" })).toBe(false);
    expect(trialModeIgnored({ NODE_ENV: "development", TRIAL_MODE: "1" })).toBe(true);
    expect(isTrialMode(PROD)).toBe(false);
    expect(trialModeIgnored(PROD)).toBe(false);
  });
  it("never on by accident: only the exact value 1", () => {
    for (const v of ["true", "yes", "0", "on", "11", ""]) expect(isTrialMode({ NODE_ENV: "production", TRIAL_MODE: v })).toBe(false);
    expect(isTrialMode({ NODE_ENV: "production", TRIAL_MODE: " 1 " })).toBe(true);
  });
  it("production: Secure + __Host- cookie, dev drivers refused; trial: non-Secure plain name, dev drivers allowed", () => {
    expect(secureCookiesEnabled(PROD)).toBe(true);
    expect(sessionCookieName(PROD)).toBe("__Host-m15_session");
    expect(devDriversAllowed(PROD)).toBe(false);
    expect(trialRobotsHeader(PROD)).toBeNull();
    expect(secureCookiesEnabled(TRIAL)).toBe(false);
    expect(sessionCookieName(TRIAL)).toBe("m15_session");
    expect(devDriversAllowed(TRIAL)).toBe(true);
    expect(trialRobotsHeader(TRIAL)).toBe("noindex, nofollow");
    // development unchanged
    expect(secureCookiesEnabled({ NODE_ENV: "development" })).toBe(false);
    expect(devDriversAllowed({ NODE_ENV: "development" })).toBe(true);
  });
});

describe("session cookie flags (setSessionCookie)", () => {
  const setCookie = async () => {
    const { setSessionCookie } = await import("@/server/auth/session");
    const res = NextResponse.json({});
    setSessionCookie(res, "tok", new Date(Date.now() + 3_600_000));
    return res.headers.get("set-cookie") ?? "";
  };
  it("production without TRIAL_MODE: __Host-m15_session; Secure; HttpOnly", async () => {
    setEnv(PROD);
    const c = await setCookie();
    expect(c).toMatch(/^__Host-m15_session=tok;/);
    expect(c).toMatch(/;\s*Secure/i);
    expect(c).toMatch(/HttpOnly/i);
  });
  it("production + TRIAL_MODE=1: m15_session without Secure (http on the LAN)", async () => {
    setEnv(TRIAL);
    const c = await setCookie();
    expect(c).toMatch(/^m15_session=tok;/);
    expect(c).not.toMatch(/Secure/i);
    expect(c).toMatch(/HttpOnly/i);
    expect(c).toMatch(/SameSite=lax/i);
  });
  it("the session reader uses the same name", async () => {
    const { COOKIES } = await import("@/server/config");
    setEnv(PROD);
    expect(COOKIES.session).toBe("__Host-m15_session");
    setEnv(TRIAL);
    expect(COOKIES.session).toBe("m15_session");
  });
});

describe("proxy: visitor cookie + robots", () => {
  const run = async () => {
    const { proxy } = await import("@/proxy");
    return proxy(new NextRequest("http://192.168.0.10:3000/zh-CN", { headers: { "user-agent": "Mozilla/5.0" } }));
  };
  it("production: Secure visitor cookie, no X-Robots-Tag override", async () => {
    setEnv(PROD);
    const res = await run();
    expect(res.headers.get("set-cookie")).toMatch(/m15_vid=.*Secure/i);
    expect(res.headers.get("x-robots-tag")).toBeNull();
  });
  it("trial: non-Secure visitor cookie + X-Robots-Tag noindex, nofollow", async () => {
    setEnv(TRIAL);
    const res = await run();
    const c = res.headers.get("set-cookie") ?? "";
    expect(c).toMatch(/m15_vid=/);
    expect(c).not.toMatch(/Secure/i);
    expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  });
});

describe("dev drivers: refused in production without TRIAL_MODE", () => {
  it("notification senders", async () => {
    const { getSenders, resolveDriver } = await import("@/server/notify/senders");
    setEnv(PROD);
    vi.stubEnv("EMAIL_DRIVER", "dev");
    vi.stubEnv("KAKAO_DRIVER", "dev");
    let s = getSenders();
    expect(s.EMAIL.available).toBe(false);
    expect(s.KAKAO.available).toBe(false);
    expect(resolveDriver("dev", PROD)).toBe("dev-refused");
    expect(resolveDriver(undefined, PROD)).toBe("none");
    setEnv(TRIAL);
    s = getSenders();
    expect(s.EMAIL.available).toBe(true);
    expect(s.EMAIL.name).toBe("dev-email");
    expect(s.KAKAO.name).toBe("dev-kakao");
    // TRIAL_MODE does not switch dev on by itself: unset stays "none"
    expect(resolveDriver(undefined, TRIAL)).toBe("none");
  });
  it("translator", async () => {
    const { getTranslator, setTranslator, translatorState } = await import("@/server/translate");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("TRANSLATOR", "dev");
    setEnv(PROD);
    setTranslator(null);
    expect(getTranslator().available).toBe(false);
    expect(translatorState({ ...PROD, TRANSLATOR: "dev" })).toBe("dev-refused");
    setEnv(TRIAL);
    setTranslator(null);
    expect(getTranslator().name).toBe("dev");
    expect(translatorState({ ...TRIAL, TRANSLATOR: "dev" })).toBe("dev");
    setTranslator(null);
    warn.mockRestore();
  });
});

describe("banner i18n", () => {
  it("trial.banner in all three dictionaries", async () => {
    const { t } = await import("@/i18n");
    expect(t("zh-CN", "trial.banner")).toBe("测试运行中 · 非真实交易");
    expect(t("ko", "trial.banner")).toBe("시험 운영 중 · 실제 거래 아님");
    expect(t("en", "trial.banner")).toBe("Test run · not real transactions");
  });
});

describe("check:ready env checks", () => {
  it("APP_ORIGIN / IP_HASH_SECRET / drivers", async () => {
    const r = await import("@/server/ops/readiness");
    expect(r.appOriginCheck(PROD).level).toBe("fail");
    expect(r.appOriginCheck({ ...PROD, APP_ORIGIN: "http://192.168.0.10:3000" }).level).toBe("fail");
    expect(r.appOriginCheck({ ...TRIAL, APP_ORIGIN: "http://192.168.0.10:3000" }).level).toBe("ok");
    expect(r.appOriginCheck({ ...TRIAL, APP_ORIGIN: "http://localhost:3000" }).level).toBe("warn");
    expect(r.appOriginCheck({ ...PROD, APP_ORIGIN: "https://mengxiang15.com" }).level).toBe("ok");
    expect(r.ipHashSecretCheck({ ...PROD, IP_HASH_SECRET: "CHANGE_ME" }).level).toBe("fail");
    expect(r.ipHashSecretCheck({ ...PROD, IP_HASH_SECRET: "a".repeat(64) }).level).toBe("ok");
    expect(r.driverCheck("EMAIL", { ...PROD, EMAIL_DRIVER: "dev" }).level).toBe("fail");
    expect(r.driverCheck("EMAIL", { ...TRIAL, EMAIL_DRIVER: "dev" }).level).toBe("info");
    expect(r.driverCheck("KAKAO", PROD).level).toBe("warn");
    expect(r.modeCheck({ NODE_ENV: "development", TRIAL_MODE: "1" }).level).toBe("warn");
    const rep = r.formatReport([r.appOriginCheck(PROD), r.ipHashSecretCheck({ ...PROD, IP_HASH_SECRET: "a".repeat(64) })]);
    expect(rep.fails).toBe(1);
    expect(rep.text).toContain("[실패] APP_ORIGIN 없음");
  });
});

describe("trial:demo / admin:create guards (no DB)", () => {
  it("trial:demo refuses without TRIAL_MODE=1 + production", async () => {
    const { assertTrialDemoAllowed } = await import("@/server/ops/trial-demo");
    expect(() => assertTrialDemoAllowed(PROD)).toThrow(/시험 운영/);
    expect(() => assertTrialDemoAllowed({ NODE_ENV: "development", TRIAL_MODE: "1" })).toThrow();
    expect(() => assertTrialDemoAllowed(TRIAL)).not.toThrow();
  });
  it("admin:create input uses the staff password policy", async () => {
    const { validateBootstrapInput } = await import("@/server/ops/admin-bootstrap");
    const code = (f: () => unknown) => {
      try {
        f();
        return null;
      } catch (e) {
        return (e as { code?: string }).code;
      }
    };
    expect(code(() => validateBootstrapInput({ email: "ops@example.com", name: "운영자", password: "short1" }))).toBe("PASSWORD_LENGTH");
    expect(code(() => validateBootstrapInput({ email: "ops@example.com", name: "운영자", password: "onlyletterslong" }))).toBe("PASSWORD_WEAK");
    expect(code(() => validateBootstrapInput({ email: "operator@example.com", name: "운영자", password: "operator12345" }))).toBe("PASSWORD_CONTAINS_EMAIL");
    expect(code(() => validateBootstrapInput({ email: "not-an-email", name: "운영자", password: "Strong-pass-2026" }))).toBe("VALIDATION");
    expect(validateBootstrapInput({ email: " Ops@Example.com ", name: " 운영자 ", password: "Strong-pass-2026" })).toMatchObject({ email: "ops@example.com", name: "운영자" });
  });
});
