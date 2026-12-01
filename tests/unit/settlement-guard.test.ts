/**
 * Guard (HANDOFF 3.6 C): settlement code must not hardcode party names/codes or split numbers.
 * Scope: src/server/settlement/** only. Values belong in migrations / seed / the admin settings API.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../src/server/settlement");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(f) ? [p] : [];
  });
}

/** strip // and /* *\/ comments so documentation may mention examples */
function code(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
}

const PARTY_LITERAL = /["'`](BROKER|STORE|INTERPRETER|PLATFORM|SUPPLIER)["'`]/;
const PARTY_NAME_KO = /["'`][^"'`]*(공인중개사|중개사|플랫폼|QR매장|통역원)[^"'`]*["'`]/;
const SPLIT_NUMBER = /(?<![\w.])(10_?000|600|1_?400|4_?000|6_?000)(?![\w.])/;

describe("settlement code has no hardcoded parties or split numbers", () => {
  const list = files(ROOT);

  it("scans the settlement module", () => {
    expect(list.length).toBeGreaterThanOrEqual(5);
  });

  for (const f of list) {
    const rel = path.relative(ROOT, f);
    const lines = code(readFileSync(f, "utf8")).split("\n");
    it(`${rel}: no party code literals`, () => {
      const hits = lines.map((l, i) => [i + 1, l] as const).filter(([, l]) => PARTY_LITERAL.test(l));
      expect(hits).toEqual([]);
    });
    it(`${rel}: no party names in string literals`, () => {
      const hits = lines.map((l, i) => [i + 1, l] as const).filter(([, l]) => PARTY_NAME_KO.test(l));
      expect(hits).toEqual([]);
    });
    it(`${rel}: no split/ratio numbers (10000 / 600 / 1400 / 4000 / 6000)`, () => {
      const hits = lines.map((l, i) => [i + 1, l] as const).filter(([, l]) => SPLIT_NUMBER.test(l));
      expect(hits).toEqual([]);
    });
  }

  it("the guard itself catches violations", () => {
    expect(PARTY_LITERAL.test(`if (p.code === "STORE")`)).toBe(true);
    expect(PARTY_NAME_KO.test(`name: "QR매장"`)).toBe(true);
    expect(SPLIT_NUMBER.test(`ratioBp: 4000`)).toBe(true);
    expect(SPLIT_NUMBER.test(`max(10_000)`)).toBe(true);
    expect(SPLIT_NUMBER.test(`BP_SCALE`)).toBe(false);
  });
});
