import type { TranslateRequest, Translator } from "./types";

/**
 * DEV ONLY (TRANSLATOR=dev): deterministic, obviously fake output so nobody mistakes it for a real translation:
 * zh-CN → "[机器翻译] <원문>", en → "[MT] <원문>". Refused in production (see getTranslator()).
 */
export const DEV_MARK = { "zh-CN": "[机器翻译] ", en: "[MT] " } as const;

export class DevTranslator implements Translator {
  readonly name = "dev";
  readonly available = true;
  async translate(req: TranslateRequest): Promise<string[]> {
    return req.texts.map((t) => (t.trim() ? DEV_MARK[req.to] + t : t));
  }
}
