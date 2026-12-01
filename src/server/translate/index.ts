import { DevTranslator } from "./dev";
import { NoopTranslator } from "./noop";
import type { Translator } from "./types";

export type { Translator, TranslateRequest, MtTargetLang } from "./types";
export { MT_TARGET_LANGS } from "./types";
export { DevTranslator, DEV_MARK } from "./dev";
export { NoopTranslator } from "./noop";

let instance: Translator | null = null;

/**
 * TRANSLATOR env: "dev" (fake, non-production only) | unset → NoopTranslator.
 * W3 adds real providers here (e.g. "papago" via Naver Cloud with keys in .env, "claude", "deepl").
 */
export function getTranslator(): Translator {
  if (instance) return instance;
  const name = (process.env.TRANSLATOR ?? "").trim().toLowerCase();
  if (name === "dev") {
    if (process.env.NODE_ENV === "production") {
      console.warn("[translate] TRANSLATOR=dev is refused in production — using NoopTranslator");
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
