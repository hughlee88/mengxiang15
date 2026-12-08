import { describe, expect, it } from "vitest";
import zhCN from "@/i18n/zh-CN.json";
import ko from "@/i18n/ko.json";
import { LOCALES, format, isLocale, t } from "@/i18n";

const dicts: Record<string, Record<string, unknown>> = { "zh-CN": zhCN, ko };
const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();

describe("i18n dictionaries", () => {
  it("customer locales are zh-CN (default) and ko only — English was removed", () => {
    expect([...LOCALES]).toEqual(["zh-CN", "ko"]);
    expect(Object.keys(dicts)).toEqual([...LOCALES]);
    for (const d of Object.values(dicts)) for (const k of Object.keys(d)) expect(k).not.toMatch(/(^|\.)en$/);
  });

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

  it.each(["ko"])("%s uses the same {placeholders} as zh-CN", (lang) => {
    for (const k of base) {
      expect(placeholders(dicts[lang]![k] as string), `${lang}:${k}`).toEqual(placeholders((zhCN as Record<string, string>)[k]!));
    }
  });
});

describe("t()", () => {
  it("interpolates vars and validates locales", () => {
    expect(t("zh-CN", "price.perMonth", { amount: "50万韩元" })).toBe("月租50万韩元");
    expect(t("ko", "detail.slide", { n: 2, total: 5 })).toBe("5장 중 2번째");
    expect(format("{a}-{b}", { a: 1 })).toBe("1-{b}");
    expect(isLocale("ko")).toBe(true);
    expect(isLocale("ja")).toBe(false);
    expect(isLocale("en")).toBe(false);
  });
});
