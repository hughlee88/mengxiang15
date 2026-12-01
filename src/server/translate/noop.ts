import type { TranslateRequest, Translator } from "./types";

/** Default when no provider is configured: never translates; jobs wait (pending) until a provider is set up. */
export class NoopTranslator implements Translator {
  readonly available = false;
  constructor(readonly name = "none") {}
  async translate(_req: TranslateRequest): Promise<string[]> {
    void _req;
    throw new Error("no machine translation provider configured (set TRANSLATOR)");
  }
}
