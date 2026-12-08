import Anthropic from "@anthropic-ai/sdk";
import type { TranslateRequest, Translator } from "./types";

/**
 * TRANSLATOR=claude — Korean → zh-CN drafts through the Claude Messages API (key: ANTHROPIC_API_KEY in the
 * server .env, never in the repo). Output is still only a DRAFT (source=machine, reviewStatus=draft): an interpreter
 * reviews and publishes it. The whole batch goes in one request and comes back as a JSON array of the same length
 * (structured output), so field order is kept; empty strings are not sent.
 */
export const CLAUDE_MT_MODEL = "claude-opus-5-5";

const TARGET: Record<TranslateRequest["to"], string> = {
  "zh-CN": "Simplified Chinese as used in mainland China (简体中文)",
};

const SYSTEM = [
  "You translate Korean text for a Jeju (South Korea) real-estate and shopping platform whose customers are mainly mainland Chinese visitors and residents.",
  "Rules:",
  "- Translate every input string into the target language. Keep the same number of strings and the same order.",
  "- Be faithful: do not add, drop, soften or exaggerate information. Never invent facts.",
  "- Keep numbers, amounts, units, dates, phone numbers, URLs, unit/room numbers and listing codes exactly as written. Korean money amounts such as '200만 원' become '200万韩元'.",
  "- Korean place and road names: give the usual Chinese name when one is well known (e.g. 제주시 → 济州市, 애월읍 → 涯月邑, 노형동 → 老衡洞); otherwise keep the Korean road name and add a romanization in brackets.",
  "- Brand and product names (e.g. ACQUA DI GIORGIO ARMANI) stay in their original Latin spelling.",
  "- Hashtags stay hashtags; translate the word after '#'. Romanized tags (e.g. #xiangshui) stay as they are.",
  "- Short labels stay short; plain, clear wording, no marketing tone.",
  "- Output only the translations, without notes.",
].join("\n");

export class ClaudeTranslator implements Translator {
  readonly name = "claude";
  readonly available = true;
  private readonly client: Anthropic;

  constructor(apiKey: string, private readonly model = CLAUDE_MT_MODEL, clientOpts: { fetch?: typeof fetch; maxRetries?: number } = {}) {
    this.client = new Anthropic({ apiKey, maxRetries: 2, timeout: 120_000, ...clientOpts });
  }

  async translate(req: TranslateRequest): Promise<string[]> {
    // only zh-CN is paid for (English was removed); never send anything else to the API
    if (!Object.hasOwn(TARGET, req.to)) throw new Error(`UNSUPPORTED_TARGET_LANG: ${String(req.to)}`);
    const idx: number[] = [];
    const src: string[] = [];
    req.texts.forEach((t, i) => {
      if (t.trim()) {
        idx.push(i);
        src.push(t);
      }
    });
    const out = req.texts.map((t) => (t.trim() ? "" : t));
    if (!src.length) return out;

    const res = await this.client.beta.messages.create({
      model: this.model,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: {
        effort: "low",
        format: {
          type: "json_schema",
          schema: {
            type: "object",
            properties: { translations: { type: "array", items: { type: "string" } } },
            required: ["translations"],
            additionalProperties: false,
          },
        },
      },
      system: SYSTEM,
      messages: [
        {
          role: "user",
          content:
            `Target language: ${TARGET[req.to]}.\n` +
            `Translate each of these ${src.length} Korean strings. Return {"translations": [...]} with exactly ${src.length} strings in the same order.\n\n` +
            JSON.stringify(src),
        },
      ],
    });

    if (res.stop_reason === "refusal") throw new Error("claude: request declined (refusal)");
    if (res.stop_reason === "max_tokens") throw new Error("claude: output too long (max_tokens)");
    let text = "";
    for (const b of res.content) if (b.type === "text") text += b.text;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error("claude: response is not JSON");
    }
    const arr = (parsed as { translations?: unknown }).translations;
    if (!Array.isArray(arr) || arr.length !== src.length || !arr.every((x) => typeof x === "string")) {
      throw new Error(`claude: expected ${src.length} translations, got ${Array.isArray(arr) ? arr.length : "none"}`);
    }
    arr.forEach((t, k) => {
      out[idx[k]!] = (t as string).trim();
    });
    return out;
  }
}
