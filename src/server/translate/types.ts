/**
 * Machine translation adapter (HANDOFF 2.8 / 5장). Provider is decided in W3 — candidates: Papago (Naver Cloud,
 * Seoul), Claude API, DeepL. Results are ALWAYS drafts (source=machine, reviewStatus=draft); an interpreter must
 * review and publish them. Never call a provider that is not reachable from Korea / China, never Google.
 */
/** Only Simplified Chinese is machine-translated (English was removed from the platform; customers are Chinese-speaking). */
export type MtTargetLang = "zh-CN";

export interface TranslateRequest {
  /** Korean source strings (the batch keeps order; empty strings come back empty) */
  texts: readonly string[];
  from: "ko";
  to: MtTargetLang;
}

export interface Translator {
  /** provider id stored on jobs / suggestions ("dev", "papago", …) */
  readonly name: string;
  /** false → jobs stay pending until a provider is configured (no attempts are consumed) */
  readonly available: boolean;
  translate(req: TranslateRequest): Promise<string[]>;
}

/** Languages the platform machine-translates Korean originals into (customer languages other than ko). */
export const MT_TARGET_LANGS: readonly MtTargetLang[] = ["zh-CN"];
