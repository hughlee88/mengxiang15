/**
 * Wording decisions 2026-12-10:
 *  - individual sellers' items: 合作卖家 / 제휴 판매자 (was 个人卖家 / 개인 판매); admin: 직접 판매자(제휴 판매자)
 *  - SPECIAL OFFER stays as is
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import zh from "@/i18n/zh-CN.json";
import ko from "@/i18n/ko.json";

describe("seller labels", () => {
  it("customer label of seller items", () => {
    expect(zh["shop.user"]).toBe("合作卖家");
    expect(ko["shop.user"]).toBe("제휴 판매자");
    const all = JSON.stringify([zh, ko]);
    expect(all).not.toContain("个人卖家");
    expect(all).not.toContain("개인 판매");
  });
  it("admin 판매 주체 option uses the same naming", () => {
    const src = readFileSync(join(process.cwd(), "src/components/admin/ContentEditor.tsx"), "utf8");
    expect(src).toContain('["SELLER", "직접 판매자(제휴 판매자)"]');
    expect(src).not.toContain("개인 판매자");
  });
  it("SPECIAL OFFER is unchanged", () => {
    expect(JSON.stringify([zh, ko])).toContain("SPECIAL OFFER");
  });
});
