/**
 * 사업자 정보 display helpers (no zod) — safe for client bundles: the customer footer, the inquiry consent placeholders and
 * the admin preview. Schema / whitelist: src/lib/business-info.ts.
 */
/**
 * Legally displayed fields only (전자상거래법 제10조·제13조 사업자 표시, 개인정보 보호법 제30조 보호책임자 연락처) — the
 * whitelist served by GET /api/public/business-info and rendered in the customer footer. zh-CN / en use the
 * companyNameZh / addressZh (companyNameEn / addressEn) variants when present, else the Korean value.
 * NOT included: privacy officer title and anything not listed here.
 */
export interface PublicBusinessInfo {
  companyName: string;
  representative: string;
  bizRegNo: string;
  mailOrderRegNo: string | null;
  address: string;
  customerPhone: string;
  customerEmail: string;
  customerWechat: string | null;
  privacyOfficer: { name: string; phone: string; email: string };
  hostingProvider: string | null;
}

/** footer labels (customer dictionaries, keys footer.biz.*) */
export const FOOTER_BIZ_KEYS = [
  "footer.biz.title", "footer.biz.company", "footer.biz.representative", "footer.biz.bizRegNo", "footer.biz.mailOrderRegNo",
  "footer.biz.address", "footer.biz.contact", "footer.biz.phone", "footer.biz.email", "footer.biz.wechat",
  "footer.biz.privacyOfficer", "footer.biz.hosting",
] as const;
export type FooterBizKey = (typeof FOOTER_BIZ_KEYS)[number];
export type FooterBizLabels = Record<FooterBizKey, string>;

/** label → value rows of the footer block (empty optional values are skipped) */
export function footerRows(info: PublicBusinessInfo, l: FooterBizLabels): [string, string][] {
  const contact = [`${l["footer.biz.phone"]} ${info.customerPhone}`, `${l["footer.biz.email"]} ${info.customerEmail}`];
  if (info.customerWechat) contact.push(`${l["footer.biz.wechat"]} ${info.customerWechat}`);
  const rows: [string, string | null][] = [
    [l["footer.biz.company"], info.companyName],
    [l["footer.biz.representative"], info.representative],
    [l["footer.biz.bizRegNo"], info.bizRegNo],
    [l["footer.biz.mailOrderRegNo"], info.mailOrderRegNo],
    [l["footer.biz.address"], info.address],
    [l["footer.biz.contact"], contact.join(" · ")],
    [l["footer.biz.privacyOfficer"], privacyOfficerText(info)],
    [l["footer.biz.hosting"], info.hostingProvider],
  ];
  return rows.filter((r): r is [string, string] => !!r[1]);
}

/** "이름 (전화 · 이메일)" */
export function privacyOfficerText(info: Pick<PublicBusinessInfo, "privacyOfficer">): string {
  const p = info.privacyOfficer;
  return `${p.name} (${p.phone} · ${p.email})`;
}

/**
 * Values for the {company} / {privacyOfficer} placeholders of inq.consent / inq.consentFull (identical in all three
 * dictionaries). Not configured → the dictionary fallbacks (inq.consentCompanyFallback / inq.consentOfficerFallback).
 */
export function consentVars(info: PublicBusinessInfo | null, fallback: { company: string; privacyOfficer: string }): { company: string; privacyOfficer: string } {
  if (!info) return { ...fallback };
  return { company: info.companyName, privacyOfficer: privacyOfficerText(info) };
}
