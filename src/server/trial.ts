/**
 * 시험 운영 (TRIAL_MODE) — owner's test run on a PC (Docker Desktop) / Codespaces before the real server exists.
 *
 * TRIAL_MODE=1 is only meaningful together with NODE_ENV=production (a production build). It is NEVER switched on
 * automatically: only the exact value "1" counts. While it is on:
 *   - cookies are not Secure (http://PC-IP:3000 from phones on the same Wi-Fi) and the session cookie drops the
 *     __Host- prefix (which requires Secure) → "m15_session"
 *   - the dev outbox senders (EMAIL_DRIVER=dev / KAKAO_DRIVER=dev) and TRANSLATOR=dev are allowed
 *   - customer & staff pages show a fixed banner "시험 운영 중 · 실제 거래 아님" (i18n key trial.banner)
 *   - pages are sent with X-Robots-Tag: noindex, nofollow
 * Without TRIAL_MODE production behaviour is unchanged (Secure + __Host- cookie, dev drivers refused).
 * Outside production (npm run dev / tests) the flag has no effect — those already use non-Secure cookies and dev drivers.
 *
 * Every function takes `env` so tests can pass a plain object; the default is the live process.env (read at request
 * time — never inlined at build, so one image serves both modes).
 */
type Env = Record<string, string | undefined>;

const live = (): Env => process.env as Env;

export const TRIAL_ENV = "TRIAL_MODE";

export function isProductionEnv(env: Env = live()): boolean {
  return env.NODE_ENV === "production";
}

/** TRIAL_MODE=1 (exactly) AND NODE_ENV=production */
export function isTrialMode(env: Env = live()): boolean {
  return isProductionEnv(env) && (env[TRIAL_ENV] ?? "").trim() === "1";
}

/** TRIAL_MODE is set (to anything) but has no effect — for warnings in check:ready / the worker log */
export function trialModeIgnored(env: Env = live()): boolean {
  return (env[TRIAL_ENV] ?? "").trim() !== "" && !isTrialMode(env);
}

/** Secure cookies: production without TRIAL_MODE */
export function secureCookiesEnabled(env: Env = live()): boolean {
  return isProductionEnv(env) && !isTrialMode(env);
}

/** __Host- prefix requires Secure → only with Secure cookies */
export function sessionCookieName(env: Env = live()): string {
  return secureCookiesEnabled(env) ? "__Host-m15_session" : "m15_session";
}

/** dev outbox senders / dev translator: allowed outside production, and in production only under TRIAL_MODE=1 */
export function devDriversAllowed(env: Env = live()): boolean {
  return !isProductionEnv(env) || isTrialMode(env);
}

/** X-Robots-Tag value forced on pages during the trial (null = leave pages as they are) */
export function trialRobotsHeader(env: Env = live()): string | null {
  return isTrialMode(env) ? "noindex, nofollow" : null;
}
