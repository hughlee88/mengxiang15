/**
 * 제휴 문의 / 合作咨询 (inquiry kind PARTNERSHIP) — 2026-12-09 owner decision. Individuals or businesses who want to work
 * with the platform write from the customer footer link (guests allowed). Shared by the form (client) and submitInquiry
 * (server); pure. The server stays authoritative.
 *
 *  - sector (부문) required; company / name optional; message required
 *  - contacts: phone, WeChat ID, e-mail — at least PARTNERSHIP_MIN_CONTACTS of the three, each one well-formed
 *  - optional photos: the 我要卖 / 帮我找 upload (same limits, ADMIN-only)
 */
export { isContactPhone } from "./find-request";

export const PARTNER_SECTORS = {
  real_estate: { ko: "부동산", zh: "房地产" },
  goods: { ko: "상품 판매", zh: "商品销售" },
  travel_agency: { ko: "여행사", zh: "旅行社" },
  lodging: { ko: "숙박업", zh: "住宿" },
  food: { ko: "음식점", zh: "餐饮" },
  beauty: { ko: "이·미용", zh: "美容美发" },
  living_service: { ko: "생활서비스", zh: "生活服务" },
  other: { ko: "기타", zh: "其他" },
} as const;
export type PartnerSector = keyof typeof PARTNER_SECTORS;
export const PARTNER_SECTOR_KEYS = Object.keys(PARTNER_SECTORS) as PartnerSector[];
export const isPartnerSector = (v: unknown): v is PartnerSector => typeof v === "string" && Object.hasOwn(PARTNER_SECTORS, v);

export const PARTNERSHIP_MIN_CONTACTS = 2;
export const PARTNERSHIP_LIMITS = { name: 60, message: 2000, email: 120 } as const;

/** a deliverable-looking address: one "@", dotted domain, no spaces; ≤ PARTNERSHIP_LIMITS.email */
export function isContactEmail(email: string): boolean {
  const e = email.trim();
  return e.length <= PARTNERSHIP_LIMITS.email && /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(e);
}

const has = (v: string | null | undefined) => typeof v === "string" && v.trim().length > 0;

/** how many of phone / WeChat ID / e-mail were given (format is checked separately) */
export function partnershipContactCount(c: { phone?: string | null; wechatId?: string | null; email?: string | null }): number {
  return [c.phone, c.wechatId, c.email].filter(has).length;
}
