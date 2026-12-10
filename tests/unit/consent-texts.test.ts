/**
 * Per-kind consent texts (consent 2026-12-v3, owner decision 2026-12-10): every public inquiry kind has its own text
 * that lists what is collected and who receives it, consistent with who can read the inquiry (inquiryScope).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import zh from "@/i18n/zh-CN.json";
import ko from "@/i18n/ko.json";
import { CONSENT_TEXT_IDS, CONSENT_TEXT_KEYS, CONSENT_TEXT_KO, consentTextId, isConsentTextId, type ConsentKind } from "@/lib/consent-texts";
import { INQUIRY_KEYS } from "@/components/customer/inquiry-keys";
import { PUBLIC_INQUIRY_KINDS } from "@/server/inquiries/service";
import { inquiryScope } from "@/server/rbac/ownership";

const D = { zh: zh as Record<string, string>, ko: ko as Record<string, string> };
const full = (lang: "zh" | "ko", kind: ConsentKind, agency = false) => D[lang][CONSENT_TEXT_KEYS[consentTextId(kind, { agency })].full]!;
const short = (lang: "zh" | "ko", kind: ConsentKind, agency = false) => D[lang][CONSENT_TEXT_KEYS[consentTextId(kind, { agency })].short]!;

describe("consent text per inquiry kind", () => {
  it("every public kind maps to its own text; TOUR depends on the agency", () => {
    const ids = PUBLIC_INQUIRY_KINDS.map((k) => consentTextId(k));
    expect(new Set(ids).size).toBe(PUBLIC_INQUIRY_KINDS.length);
    expect(consentTextId("TOUR", { agency: true })).toBe("tour_agency");
    expect(consentTextId("TOUR")).toBe("tour_platform");
    expect(consentTextId("RENT")).toBe("rent");
    for (const id of CONSENT_TEXT_IDS) {
      expect(isConsentTextId(id)).toBe(true);
      expect(CONSENT_TEXT_KO[id]).toBeTruthy();
    }
    expect(isConsentTextId("bogus")).toBe(false);
  });

  it("both dictionaries have every text, the form receives them, placeholders are kept", () => {
    for (const id of CONSENT_TEXT_IDS) {
      for (const k of [CONSENT_TEXT_KEYS[id].short, CONSENT_TEXT_KEYS[id].full]) {
        expect((INQUIRY_KEYS as readonly string[]).includes(k), k).toBe(true);
        for (const lang of ["zh", "ko"] as const) {
          const t = D[lang][k];
          expect(t, `${lang} ${k}`).toBeTruthy();
          expect(t).toContain("{company}");
          // only {company} / {privacyOfficer} / {agency} (tour_agency) are filled by the form
          for (const m of t!.match(/\{(\w+)\}/g) ?? []) expect(["{company}", "{privacyOfficer}", "{agency}"]).toContain(m);
          if (id !== "tour_agency") expect(t).not.toContain("{agency}");
        }
        if (k === CONSENT_TEXT_KEYS[id].full) for (const lang of ["zh", "ko"] as const) expect(D[lang][k]).toContain("{privacyOfficer}");
      }
    }
  });

  it("only the rent text speaks of move-in date and stay length", () => {
    expect(full("zh", "RENT")).toContain("入住日期");
    expect(full("ko", "RENT")).toContain("입주 희망일");
    for (const k of ["ESTATE", "LAND_REPORT", "SHOP", "AD", "ASK", "SELL_REQUEST", "TOUR"] as const) {
      expect(full("zh", k), k).not.toMatch(/入住|入住时长|房源/);
      expect(full("ko", k), k).not.toMatch(/입주 희망일|체류 기간/);
    }
  });

  it("recipients match who can read the inquiry", () => {
    // broker office sees ESTATE / LAND_REPORT inquiries of its listings (officeId) → named in the text
    expect(inquiryScope({ id: "b", role: "BROKER", officeId: "o1" } as never)).toEqual({ officeId: "o1" });
    for (const k of ["ESTATE", "LAND_REPORT"] as const) {
      expect(short("zh", k)).toContain("持证中介事务所");
      expect(full("zh", k)).toContain("持证中介事务所");
      expect(short("ko", k)).toContain("공인중개사무소");
      expect(full("ko", k)).toContain("공인중개사무소");
    }
    // platform-handled kinds: no broker, interpreter only; sellers / advertisers get no personal data
    for (const k of ["SHOP", "AD", "ASK", "SELL_REQUEST", "TOUR"] as const) {
      expect(full("zh", k), k).not.toContain("持证中介事务所");
      expect(full("zh", k), k).toContain("翻译");
      expect(full("ko", k), k).toContain("통역원");
    }
    expect(full("zh", "SHOP")).toContain("不会提供给卖家");
    expect(full("ko", "SHOP")).toContain("판매자에게는 제공하지 않습니다");
    expect(full("zh", "AD")).toContain("不会提供给该商家");
    expect(full("ko", "AD")).toContain("상점에는 제공하지 않습니다");
    // 我要卖 photos: platform staff only
    expect(full("zh", "SELL_REQUEST")).toContain("商品照片只有{company}工作人员可以查看");
    expect(full("ko", "SELL_REQUEST")).toContain("상품 사진은 {company} 직원만 볼 수 있고");
    // tour without an agency: not given to an agency; with an agency: the agency is named
    expect(full("zh", "TOUR")).toContain("不提供给旅行社");
    expect(full("zh", "TOUR", true)).toContain("{agency}");
    // what is collected
    expect(full("zh", "SELL_REQUEST")).toContain("商品照片（选填）");
    expect(full("zh", "TOUR")).toContain("出行日期、人数");
    expect(full("zh", "ASK")).toContain("咨询内容");
    expect(full("zh", "LAND_REPORT")).toContain("付费");
  });

  it("migration bumps the consent version to 2026-12-v3 and adds inquiries.consent_text", () => {
    const sql = readFileSync(join(process.cwd(), "prisma/migrations/20261222120000_pin6_consent_v3_rent_min_months/migration.sql"), "utf8");
    expect(sql).toContain("'consent.currentVersion', '\"2026-12-v3\"'");
    expect(sql).toContain('ALTER TABLE "inquiries" ADD COLUMN "consent_text" TEXT;');
  });
});
