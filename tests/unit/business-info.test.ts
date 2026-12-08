/**
 * 사업자 정보 (settings business.info): validation, public whitelist, footer hidden when unset, consent placeholders,
 * check:ready level, office regNo / bizRegNo / vatType, brokerVatIncluded default. Values are FORMAT EXAMPLES only.
 */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import zhCN from "@/i18n/zh-CN.json";
import ko from "@/i18n/ko.json";
import { pick, format } from "@/i18n";
import { businessInfoSchema, isConfigured, publicBusinessInfo, type BusinessInfo } from "@/lib/business-info";
import { consentVars, footerRows, FOOTER_BIZ_KEYS } from "@/lib/business-info-view";
import { BusinessInfoFooter } from "@/components/shared/BusinessInfoFooter";
import { parseSettingValue, SETTING_KEYS } from "@/server/settings";
import { businessInfoCheck } from "@/server/ops/readiness";
import { adminOfficeSchema, officeSchema } from "@/server/offices";
import { defaultBrokerVatIncluded } from "@/server/contracts/submissions";
import { ApiError } from "@/server/errors";

const SAMPLE: BusinessInfo = {
  companyName: "예시상사 주식회사",
  companyNameZh: "示例商社",
  representative: "홍길동",
  bizRegNo: "000-00-00000",
  address: "제주특별자치도 예시시 예시로 1",
  addressEn: "1 Example-ro, Jeju",
  customerPhone: "000-0000-0000",
  customerEmail: "help@example.com",
  customerWechat: "example_cs",
  privacyOfficer: { name: "김예시", title: "이사", phone: "010-0000-0000", email: "privacy@example.com" },
  hostingProvider: "예시클라우드",
};

describe("business.info validation", () => {
  it("setting key exists; empty object (initial migration value) is valid and means 'not configured'", () => {
    expect(SETTING_KEYS).toContain("business.info");
    expect(parseSettingValue("business.info", {})).toEqual({});
    expect(isConfigured(parseSettingValue("business.info", {}))).toBe(false);
    expect(isConfigured(parseSettingValue("business.info", SAMPLE))).toBe(true);
  });

  it("required fields, partial objects rejected (also through the generic settings route)", () => {
    expect(() => parseSettingValue("business.info", { companyName: "x" })).toThrow(ApiError);
    const noRep: Partial<BusinessInfo> = { ...SAMPLE };
    delete noRep.representative;
    expect(businessInfoSchema.safeParse(noRep).success).toBe(false);
    expect(businessInfoSchema.safeParse({ ...SAMPLE, privacyOfficer: { name: "a", phone: "010-0000-0000" } }).success).toBe(false);
    expect(businessInfoSchema.safeParse({ ...SAMPLE, extra: 1 }).success).toBe(false);
  });

  it("사업자등록번호 ###-##-#####", () => {
    for (const ok of ["000-00-00000", "123-45-67890"]) expect(businessInfoSchema.safeParse({ ...SAMPLE, bizRegNo: ok }).success).toBe(true);
    for (const bad of ["1234567890", "123-456-7890", "12-34-56789", "abc-de-fghij", "123-45-678901"]) expect(businessInfoSchema.safeParse({ ...SAMPLE, bizRegNo: bad }).success, bad).toBe(false);
  });

  it("phones: digits and hyphens, 8–12 digits", () => {
    for (const ok of ["064-000-0000", "1588-0000", "010-0000-0000", "0640000000"]) expect(businessInfoSchema.safeParse({ ...SAMPLE, customerPhone: ok }).success, ok).toBe(true);
    for (const bad of ["+82-10-0000-0000", "064 000 0000", "064--000-0000", "-064-000-0000", "123", "010-0000-0000-0000", "tel"]) expect(businessInfoSchema.safeParse({ ...SAMPLE, customerPhone: bad }).success, bad).toBe(false);
    expect(businessInfoSchema.safeParse({ ...SAMPLE, privacyOfficer: { ...SAMPLE.privacyOfficer, phone: "x" } }).success).toBe(false);
    expect(businessInfoSchema.safeParse({ ...SAMPLE, customerEmail: "not-an-email" }).success).toBe(false);
  });

  it("optional fields: empty strings are dropped (통신판매업 신고번호 not yet issued)", () => {
    const r = businessInfoSchema.parse({ ...SAMPLE, mailOrderRegNo: "  ", hostingProvider: "", companyNameEn: "" });
    const stored = JSON.parse(JSON.stringify(r));
    expect(stored).not.toHaveProperty("mailOrderRegNo");
    expect(stored).not.toHaveProperty("hostingProvider");
    expect(stored).not.toHaveProperty("companyNameEn");
  });
});

describe("public whitelist", () => {
  it("returns only the legally displayed fields; null when not configured", () => {
    expect(publicBusinessInfo({}, "zh-CN")).toBeNull();
    expect(publicBusinessInfo(null, "ko")).toBeNull();
    const p = publicBusinessInfo(SAMPLE, "ko")!;
    expect(Object.keys(p).sort()).toEqual(
      ["address", "bizRegNo", "companyName", "customerEmail", "customerPhone", "customerWechat", "hostingProvider", "mailOrderRegNo", "privacyOfficer", "representative"].sort(),
    );
    expect(Object.keys(p.privacyOfficer).sort()).toEqual(["email", "name", "phone"]);
    expect(JSON.stringify(p)).not.toContain("이사"); // officer title is admin-only
    expect(p.mailOrderRegNo).toBeNull();
  });

  it("zh variants when present, else Korean; legacy English values are accepted but never shown", () => {
    expect(publicBusinessInfo(SAMPLE, "zh-CN")).toMatchObject({ companyName: "示例商社", address: SAMPLE.address });
    expect(JSON.stringify(publicBusinessInfo(SAMPLE, "zh-CN"))).not.toContain("Example-ro");
    expect(JSON.stringify(publicBusinessInfo(SAMPLE, "ko"))).not.toContain("Example-ro");
    expect(publicBusinessInfo(SAMPLE, "ko")).toMatchObject({ companyName: SAMPLE.companyName, address: SAMPLE.address });
  });
});

describe("customer footer block", () => {
  it.each(["zh-CN", "ko"] as const)("%s: hidden when unset; rows when set; empty optional lines omitted", (lang) => {
    const labels = pick(lang, FOOTER_BIZ_KEYS);
    expect(renderToStaticMarkup(createElement(BusinessInfoFooter, { info: null, labels }))).toBe("");
    const info = publicBusinessInfo(SAMPLE, lang)!;
    const html = renderToStaticMarkup(createElement(BusinessInfoFooter, { info, labels }));
    expect(html).toContain('data-biz="1"');
    expect(html).toContain("000-00-00000");
    expect(html).toContain("privacy@example.com");
    expect(html).not.toContain(labels["footer.biz.mailOrderRegNo"]); // not reported yet → no line, no placeholder
    const withNo = footerRows({ ...info, mailOrderRegNo: "제0000-예시-0000호" }, labels);
    expect(withNo.find(([k]) => k === labels["footer.biz.mailOrderRegNo"])?.[1]).toBe("제0000-예시-0000호");
  });
});

describe("consent placeholders", () => {
  const dicts = { "zh-CN": zhCN, ko } as Record<string, Record<string, string>>;
  it.each(Object.keys(dicts))("%s: consent texts reference {company}; full text names the privacy officer; filled leaves no placeholder", (lang) => {
    const d = dicts[lang]!;
    expect(d["inq.consent"]).toContain("{company}");
    expect(d["inq.consentFull"]).toContain("{company}");
    expect(d["inq.consentFull"]).toContain("{privacyOfficer}");
    const fb = { company: d["inq.consentCompanyFallback"]!, privacyOfficer: d["inq.consentOfficerFallback"]! };
    const unset = format(d["inq.consentFull"]!, consentVars(null, fb));
    expect(unset).not.toMatch(/\{\w+\}/);
    expect(unset).toContain(fb.company);
    const set = format(d["inq.consentFull"]!, consentVars(publicBusinessInfo(SAMPLE, lang as "ko"), fb));
    expect(set).not.toMatch(/\{\w+\}/);
    expect(set).toContain("김예시 (010-0000-0000 · privacy@example.com)");
    expect(format(d["inq.consent"]!, consentVars(publicBusinessInfo(SAMPLE, lang as "ko"), fb))).not.toMatch(/\{\w+\}/);
  });
});

describe("check:ready 사업자 정보", () => {
  const prod = { NODE_ENV: "production" };
  const trial = { NODE_ENV: "production", TRIAL_MODE: "1" };
  it("missing → FAIL in production, WARN in trial / development; set → ok", () => {
    expect(businessInfoCheck({}, prod)).toMatchObject({ id: "business_info", level: "fail", title: "사업자 정보 미입력" });
    expect(businessInfoCheck(null, prod).level).toBe("fail");
    expect(businessInfoCheck({}, trial).level).toBe("warn");
    expect(businessInfoCheck({}, { NODE_ENV: "development" }).level).toBe("warn");
    expect(businessInfoCheck(SAMPLE, prod).level).toBe("ok");
  });
});

describe("broker office: regNo free text, staff-only bizRegNo / vatType", () => {
  it("regNo (중개사무소 개설등록번호) accepts old and new formats as free text", () => {
    for (const r of ["가-0000-0000", "제00000-0000-00000호", "  가-1-2  "]) expect(officeSchema.partial().parse({ regNo: r }).regNo).toBe(r.trim());
  });
  it("bizRegNo format / empty → null; vatType enum; brokers cannot send them", () => {
    expect(adminOfficeSchema.partial().parse({ bizRegNo: "" }).bizRegNo).toBeNull();
    expect(adminOfficeSchema.partial().parse({ bizRegNo: "000-00-00000", vatType: "SIMPLIFIED" })).toEqual({ bizRegNo: "000-00-00000", vatType: "SIMPLIFIED" });
    expect(() => adminOfficeSchema.partial().parse({ bizRegNo: "0000000000" })).toThrow();
    expect(() => adminOfficeSchema.partial().parse({ vatType: "간이" })).toThrow();
    expect(() => officeSchema.partial().parse({ bizRegNo: "000-00-00000" })).toThrow();
  });
  it("brokerVatIncluded default: 일반과세자 true, 간이과세자 / 미입력 false", () => {
    expect(defaultBrokerVatIncluded("GENERAL")).toBe(true);
    expect(defaultBrokerVatIncluded("SIMPLIFIED")).toBe(false);
    expect(defaultBrokerVatIncluded(null)).toBe(false);
  });
});
