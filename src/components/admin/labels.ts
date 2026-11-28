import { EST_FIELDS, LEGAL_FIELDS, OFFICE_FIELDS, TERMS_FIELDS } from "@/lib/listing-fields";

export const STATUS_KO: Record<string, string> = { draft: "작성 중", pending: "승인 대기", approved: "공개", hidden: "숨김" };
export const REVIEW_KO: Record<string, string> = { draft: "번역 초안", reviewed: "검수 완료", published: "공개" };
export const SOURCE_KO: Record<string, string> = { original: "원문", machine: "자동 번역", human: "사람 번역" };
export const ROLE_KO: Record<string, string> = {
  ADMIN: "플랫폼 운영자", BROKER: "공인중개사", INTERPRETER: "통역원", STORE: "QR 매장", AGENCY: "여행사",
  ADVERTISER: "광고주", SELLER: "판매자", CUSTOMER: "고객",
};
export const SEC_KO: Record<string, string> = { rent: "임대", estate: "부동산" };

const FIELD_LABELS: Record<string, string> = { area: "지역(동)", price: "가격" };
for (const f of LEGAL_FIELDS) FIELD_LABELS[`legal.${f.key}`] = f.ko;
for (const f of TERMS_FIELDS) FIELD_LABELS[`terms.${f.key}`] = f.ko;
for (const f of OFFICE_FIELDS) FIELD_LABELS[`office.${f.key}`] = f.ko;
for (const g of Object.values(EST_FIELDS)) for (const f of g) FIELD_LABELS[`est.${f.key}`] = f.ko;

/** "legal.addr" → "소재지" (falls back to the path) */
export function fieldLabel(path: string): string {
  return FIELD_LABELS[path] ?? FIELD_LABELS[path.replace(/^(legal|terms|est)\./, "")] ?? path;
}
