import { describe, expect, it } from "vitest";
import { ClaudeTranslator, CLAUDE_MT_MODEL } from "@/server/translate/claude";
import { translatorState } from "@/server/translate";

function fakeFetch(reply: (body: Record<string, unknown>) => unknown, seen: Record<string, unknown>[] = []) {
  return (async (_url: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    seen.push(body);
    return new Response(JSON.stringify(reply(body)), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
}
const msg = (text: string, stop = "end_turn") => ({
  id: "msg_1", type: "message", role: "assistant", model: CLAUDE_MT_MODEL, stop_reason: stop, stop_sequence: null,
  content: [{ type: "text", text }], usage: { input_tokens: 1, output_tokens: 1 },
});

describe("ClaudeTranslator", () => {
  it("sends only non-empty strings and puts results back in order", async () => {
    const seen: Record<string, unknown>[] = [];
    const t = new ClaudeTranslator("k", CLAUDE_MT_MODEL, { fetch: fakeFetch(() => msg(JSON.stringify({ translations: ["押金", " 月租 "] })), seen), maxRetries: 0 });
    const out = await t.translate({ texts: ["보증금", "", "월세"], from: "ko", to: "zh-CN" });
    expect(out).toEqual(["押金", "", "月租"]);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.model).toBe(CLAUDE_MT_MODEL);
    expect(JSON.stringify(seen[0]!.messages)).toContain("보증금");
    expect(JSON.stringify(seen[0]!.messages)).not.toContain('""');
  });

  it("does not call the API for an all-empty batch", async () => {
    const seen: Record<string, unknown>[] = [];
    const t = new ClaudeTranslator("k", CLAUDE_MT_MODEL, { fetch: fakeFetch(() => msg("{}"), seen), maxRetries: 0 });
    expect(await t.translate({ texts: ["", " "], from: "ko", to: "zh-CN" })).toEqual(["", " "]);
    expect(seen).toHaveLength(0);
  });

  it("rejects a wrong number of translations, non-JSON and refusals", async () => {
    const mk = (r: unknown) => new ClaudeTranslator("k", CLAUDE_MT_MODEL, { fetch: fakeFetch(() => r), maxRetries: 0 });
    await expect(mk(msg(JSON.stringify({ translations: ["a"] }))).translate({ texts: ["가", "나"], from: "ko", to: "zh-CN" })).rejects.toThrow(/expected 2/);
    await expect(mk(msg("hello")).translate({ texts: ["가"], from: "ko", to: "zh-CN" })).rejects.toThrow(/not JSON/);
    await expect(mk(msg("", "refusal")).translate({ texts: ["가"], from: "ko", to: "zh-CN" })).rejects.toThrow(/refusal/);
  });

  it("English was removed: an en request is refused without calling the API; the prompt targets Chinese only", async () => {
    const seen: Record<string, unknown>[] = [];
    const t = new ClaudeTranslator("k", CLAUDE_MT_MODEL, { fetch: fakeFetch(() => msg(JSON.stringify({ translations: ["x"] })), seen), maxRetries: 0 });
    await expect(t.translate({ texts: ["가"], from: "ko", to: "en" as never })).rejects.toThrow(/UNSUPPORTED_TARGET_LANG/);
    expect(seen).toHaveLength(0);
    await t.translate({ texts: ["가"], from: "ko", to: "zh-CN" });
    expect(JSON.stringify(seen[0])).not.toMatch(/English/);
  });
});

describe("translatorState claude", () => {
  it("needs ANTHROPIC_API_KEY", () => {
    expect(translatorState({ TRANSLATOR: "claude", ANTHROPIC_API_KEY: "x" })).toBe("claude");
    expect(translatorState({ TRANSLATOR: "claude" })).toBe("claude-no-key");
  });
});
