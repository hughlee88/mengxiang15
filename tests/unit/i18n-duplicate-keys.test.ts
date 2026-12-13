import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** JSON.parse keeps the LAST of two equal keys silently — a second "life.title" once replaced the listing box title. */
describe("customer dictionaries have no duplicate keys", () => {
  for (const f of ["zh-CN.json", "ko.json"]) {
    it(f, () => {
      const text = readFileSync(path.join(process.cwd(), "src/i18n", f), "utf8");
      const keys = [...text.matchAll(/^\s*"((?:[^"\\]|\\.)+)"\s*:/gm)].map((m) => m[1]);
      const dup = keys.filter((k, i) => keys.indexOf(k) !== i);
      expect(dup).toEqual([]);
    });
  }
});
