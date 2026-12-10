/**
 * Per-kind personal-data consent texts of the customer inquiry form (consent 2026-12-v3, owner decision 2026-12-10).
 * Pure module shared by the client form (which text to show) and the server (which text the inquiry records in
 * inquiries.consent_text). Each text names exactly what is collected and who receives it — keep it in line with
 * who can actually read the inquiry (src/server/rbac/ownership.ts inquiryScope, inquiries/service.ts):
 *  - rent / estate / land_report: platform staff, the broker office of the listing (officeId), assigned interpreter
 *  - shop / ad / ask / sell / tour_platform: platform staff + assigned interpreter. Sellers / advertisers only get a
 *    notice without customer data; 我要卖 photos are platform-staff only
 *  - tour_agency: the travel product's agency (agencyId) + platform staff
 *  - find / partnership: platform staff only (ADMIN_ONLY_KINDS)
 * The dictionary texts use the {company} / {privacyOfficer} placeholders (tour_agency also {agency}).
 */
export type ConsentKind =
  | "RENT" | "ESTATE" | "ASK" | "SHOP" | "TOUR" | "AD" | "LAND_REPORT" | "SELL_REQUEST" | "FIND_REQUEST" | "PARTNERSHIP";

export const CONSENT_TEXT_IDS = [
  "rent", "estate", "land_report", "shop", "ad", "ask", "sell", "tour_agency", "tour_platform", "find", "partnership",
] as const;
export type ConsentTextId = (typeof CONSENT_TEXT_IDS)[number];

/**
 * Which consent text applies. `agency`: TOUR inquiry of a travel product handled by a registered (active) agency —
 * its contact data goes to that agency.
 */
export function consentTextId(kind: ConsentKind, opts: { agency?: boolean } = {}): ConsentTextId {
  switch (kind) {
    case "RENT":
      return "rent";
    case "ESTATE":
      return "estate";
    case "LAND_REPORT":
      return "land_report";
    case "SHOP":
      return "shop";
    case "AD":
      return "ad";
    case "ASK":
      return "ask";
    case "SELL_REQUEST":
      return "sell";
    case "TOUR":
      return opts.agency ? "tour_agency" : "tour_platform";
    case "FIND_REQUEST":
      return "find";
    case "PARTNERSHIP":
      return "partnership";
  }
}

/** dictionary keys (short checkbox line / full text) per consent text */
export const CONSENT_TEXT_KEYS = {
  rent: { short: "inq.consent", full: "inq.consentFull" },
  estate: { short: "inq.consentEstate", full: "inq.consentEstateFull" },
  land_report: { short: "inq.consentReport", full: "inq.consentReportFull" },
  shop: { short: "inq.consentShop", full: "inq.consentShopFull" },
  ad: { short: "inq.consentAd", full: "inq.consentAdFull" },
  ask: { short: "inq.consentAsk", full: "inq.consentAskFull" },
  sell: { short: "inq.consentSell", full: "inq.consentSellFull" },
  tour_agency: { short: "inq.consentTour", full: "inq.consentTourFull" },
  tour_platform: { short: "inq.consentTourPlatform", full: "inq.consentTourPlatformFull" },
  find: { short: "inq.consentFind", full: "inq.consentFindFull" },
  partnership: { short: "inq.consentPartner", full: "inq.consentPartnerFull" },
} as const satisfies Record<ConsentTextId, { short: string; full: string }>;

/** Korean label of the agreed text (staff inquiry detail) */
export const CONSENT_TEXT_KO: Record<ConsentTextId, string> = {
  rent: "임대 문의",
  estate: "부동산 문의",
  land_report: "토지 보고서 요청",
  shop: "쇼핑 상품 문의",
  ad: "제휴 상점 문의",
  ask: "자문",
  sell: "내 물건 팔기",
  tour_agency: "여행 상품 (여행사 제공)",
  tour_platform: "여행 상품 (플랫폼 상담)",
  find: "구해 주세요",
  partnership: "제휴 문의",
};

export const isConsentTextId = (v: unknown): v is ConsentTextId => typeof v === "string" && (CONSENT_TEXT_IDS as readonly string[]).includes(v);
