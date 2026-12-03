import { DevTranslator } from "./dev";
import { NoopTranslator } from "./noop";
import type { Translator } from "./types";
import { devDriversAllowed } from "../trial";

export type { Translator, TranslateRequest, MtTargetLang } from "./types";
export { MT_TARGET_LANGS } from "./types";
export { DevTranslator, DEV_MARK } from "./dev";
export { NoopTranslator } from "./noop";

let instance: Translator | null = null;

/**
 * TRANSLATOR env: "dev" (fake; outside production, or in production only with TRIAL_MODE=1) | unset → NoopTranslator.
 * W3 adds real providers here (e.g. "papago" via Naver Cloud with keys in .env, "claude", "deepl").
 */
export function getTranslator(): Translator {
  if (instance) return instance;
  const name = (process.env.TRANSLATOR ?? "").trim().toLowerCase();
  if (name === "dev") {
    if (!devDriversAllowed()) {
      console.warn("[translate] TRANSLATOR=dev is refused in production (without TRIAL_MODE=1) — using NoopTranslator");
      instance = new NoopTranslator("dev-refused");
    } else instance = new DevTranslator();
  } else {
    if (name && name !== "none") console.warn(`[translate] provider "${name}" is not implemented yet (W3) — using NoopTranslator`);
    instance = new NoopTranslator(name || "none");
  }
  return instance;
}

/** Tests / workers: inject a translator (null → re-read env). */
export function setTranslator(t: Translator | null) {
  instance = t;
}

/** Effective translator for check:ready (pure, does not create an instance). */
export function translatorState(env: Record<string, string | undefined> = process.env as Record<string, string | undefined>): "dev" | "dev-refused" | "none" | "unimplemented" {
  const name = (env.TRANSLATOR ?? "").trim().toLowerCase();
  if (name === "dev") return devDriversAllowed(env) ? "dev" : "dev-refused";
  if (!name || name === "none") return "none";
  return "unimplemented";
}
