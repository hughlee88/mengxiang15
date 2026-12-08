/**
 * 사업자 정보 (platform operator info) — settings key `business.info` (versioned like every setting; the migration
 * inserts an EMPTY object, real values are entered by ADMIN in /admin/settings → 사업자 정보).
 * Pure module (schema + display helpers) shared by the server, the customer footer, the inquiry consent text and the
 * admin preview. No values live in code: an empty object means "not configured" and the footer shows nothing.
 */
import { z } from "zod";
import type { PublicBusinessInfo } from "./business-info-view";

export type { PublicBusinessInfo } from "./business-info-view";

/** 사업자등록번호 ###-##-##### */
export const BIZ_REG_NO_RE = /^\d{3}-\d{2}-\d{5}$/;
/** phone: digit groups separated by single hyphens, 8–12 digits in total (예: 064-123-4567, 1588-1234, 010-1234-5678) */
export const PHONE_RE = /^(?=(?:\D*\d){8,12}\D*$)\d+(?:-\d+)*$/;
/** WeChat ID (same character rule as the customer login, src/server/auth WECHAT_ID_RE) */
export const WECHAT_RE = /^[A-Za-z0-9_\-.+@]{3,40}$/;

const req = (max: number) => z.string().trim().min(1, "필수 항목입니다").max(max);
/** optional text: "" / whitespace → absent (forms send empty strings) */
const opt = <T extends z.ZodType>(s: T) => z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), s.optional());
const phone = z.string().trim().regex(PHONE_RE, "숫자와 하이픈(-)만, 8~12자리로 입력하세요 (예: 064-123-4567)");
const email = z.string().trim().max(120).pipe(z.email("이메일 형식이 올바르지 않습니다"));

export const businessInfoSchema = z
  .object({
    /** 상호 (사업자등록증의 상호) */
    companyName: req(100),
    companyNameZh: opt(z.string().trim().max(100)),
    /** legacy (English was removed): still accepted so older stored versions stay valid; never displayed */
    companyNameEn: opt(z.string().trim().max(100)),
    /** 대표자 성명 */
    representative: req(60),
    /** 사업자등록번호 */
    bizRegNo: z.string().trim().regex(BIZ_REG_NO_RE, "사업자등록번호는 ###-##-##### 형식입니다 (예: 123-45-67890)"),
    /** 통신판매업 신고번호 (신고한 경우) */
    mailOrderRegNo: opt(z.string().trim().max(60)),
    /** 사업장 소재지 */
    address: req(200),
    addressZh: opt(z.string().trim().max(200)),
    /** legacy, see companyNameEn */
    addressEn: opt(z.string().trim().max(200)),
    customerPhone: phone,
    customerEmail: email,
    customerWechat: opt(z.string().trim().regex(WECHAT_RE, "위챗 ID는 영문·숫자·_-.+@ 3~40자입니다")),
    /** 개인정보 보호책임자 */
    privacyOfficer: z
      .object({
        name: req(60),
        title: opt(z.string().trim().max(60)),
        phone,
        email,
      })
      .strict(),
    /** 호스팅 서비스 제공자 (예: 네이버클라우드) */
    hostingProvider: opt(z.string().trim().max(100)),
  })
  .strict();

export type BusinessInfo = z.infer<typeof businessInfoSchema>;

/** stored setting value: {} (not configured — the initial migration value) or a complete, valid BusinessInfo */
export type BusinessInfoSetting = BusinessInfo | Record<string, never>;
export const businessInfoSettingSchema = z.unknown().transform((v, ctx): BusinessInfoSetting => {
  if (v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 0) return {};
  const r = businessInfoSchema.safeParse(v);
  if (r.success) return r.data;
  for (const i of r.error.issues) ctx.addIssue({ code: "custom", message: i.message, path: i.path });
  return z.NEVER;
});

export function isConfigured(v: BusinessInfoSetting | null | undefined): v is BusinessInfo {
  return !!v && "companyName" in v && !!v.companyName;
}

export type InfoLang = "zh-CN" | "ko";

/** legally displayed fields only (whitelist — see PublicBusinessInfo); null when not configured */
export function publicBusinessInfo(v: BusinessInfoSetting | null | undefined, lang: InfoLang): PublicBusinessInfo | null {
  if (!isConfigured(v)) return null;
  const pickLang = (ko: string, zh?: string) => (lang === "zh-CN" ? zh || ko : ko);
  return {
    companyName: pickLang(v.companyName, v.companyNameZh),
    representative: v.representative,
    bizRegNo: v.bizRegNo,
    mailOrderRegNo: v.mailOrderRegNo ?? null,
    address: pickLang(v.address, v.addressZh),
    customerPhone: v.customerPhone,
    customerEmail: v.customerEmail,
    customerWechat: v.customerWechat ?? null,
    privacyOfficer: { name: v.privacyOfficer.name, phone: v.privacyOfficer.phone, email: v.privacyOfficer.email },
    hostingProvider: v.hostingProvider ?? null,
  };
}
