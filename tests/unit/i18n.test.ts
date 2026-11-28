import { describe, expect, it } from "vitest";
import zhCN from "@/i18n/zh-CN.json";
import ko from "@/i18n/ko.json";
import en from "@/i18n/en.json";
import { format, isLocale, t } from "@/i18n";

const dicts: Record<string, Record<string, unknown>> = { "zh-CN": zhCN, ko, en };
const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();

describe("i18n dictionaries", () => {
  const base = Object.keys(zhCN).sort();

  it.each(Object.keys(dicts))("%s has exactly the zh-CN key set", (lang) => {
    expect(Object.keys(dicts[lang]!).sort()).toEqual(base);
  });

  it.each(Object.keys(dicts))("%s has no empty or non-string values", (lang) => {
    for (const [k, v] of Object.entries(dicts[lang]!)) {
      expect(typeof v, `${lang}:${k}`).toBe("string");
      expect((v as string).trim().length, `${lang}:${k}`).toBeGreaterThan(0);
    }
  });

  it.each(["ko", "en"])("%s uses the same {placeholders} as zh-CN", (lang) => {
    for (const k of base) {
      expect(placeholders(dicts[lang]![k] as string), `${lang}:${k}`).toEqual(placeholders((zhCN as Record<string, string>)[k]!));
    }
  });
});

describe("t()", () => {
  it("interpolates vars and validates locales", () => {
    expect(t("zh-CN", "price.perMonth", { amount: "₩500,000" })).toBe("₩500,000/月");
    expect(t("en", "detail.slide", { n: 2, total: 5 })).toBe("2 of 5");
    expect(format("{a}-{b}", { a: 1 })).toBe("1-{b}");
    expect(isLocale("ko")).toBe(true);
    expect(isLocale("ja")).toBe(false);
  });
});
