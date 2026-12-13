import type { MsgKey } from "@/i18n";

/** public inquiry kinds the customer forms submit (server: PUBLIC_INQUIRY_KINDS) */
export type InquiryKind = "RENT" | "ESTATE" | "ASK" | "SHOP" | "TOUR" | "AD" | "LAND_REPORT" | "SELL_REQUEST" | "FIND_REQUEST" | "PARTNERSHIP";

/** Strings passed to the client <InquiryForm> (kept out of the "use client" module so the server can pick them). */
export const INQUIRY_KEYS = [
  "inq.close", "inq.loading", "inq.requiredMark", "inq.wechatId", "inq.wechatIdPh", "inq.name", "inq.phone", "inq.moveIn",
  "inq.stay", "inq.stayByMonths", "inq.stayByDays", "inq.stayMonthsUnit", "inq.stayDaysUnit", "inq.stayMin", "inq.stayMin_one", "inq.people",
  "inq.peopleValue", "inq.peopleMax", "inq.peopleOverOk", "inq.message", "inq.messageAsk", "inq.messageAskPh",
  "inq.store.title", "inq.store.hint", "inq.store.code", "inq.store.photo", "inq.store.unsure",
  "inq.done.ref", "inq.done.reply", "inq.done.night", "inq.done.official", "inq.done.copyId", "common.copied", "common.copyFail",
  "inq.consent", "inq.consentMore", "inq.consentLess", "inq.consentVersion", "inq.consentFull",
  "inq.consentFind", "inq.consentFindFull", "inq.consentPartner", "inq.consentPartnerFull", "inq.consentTour", "inq.consentTourFull",
  "inq.consentEstate", "inq.consentEstateFull", "inq.consentReport", "inq.consentReportFull", "inq.consentShop", "inq.consentShopFull",
  "inq.consentAd", "inq.consentAdFull", "inq.consentAsk", "inq.consentAskFull", "inq.consentSell", "inq.consentSellFull",
  "inq.consentTourPlatform", "inq.consentTourPlatformFull", "inq.err.CONSENT_TEXT_CHANGED",
  "inq.done.bodyTour", "travel.policyTitle", "travel.policyNote",
  "inq.consentCompanyFallback", "inq.consentOfficerFallback",
  "inq.submit", "inq.submitAsk", "inq.submitShop", "inq.submitTour", "inq.submitAd", "inq.submitReport", "inq.submitSell", "inq.submitFind",
  "inq.submitting", "inq.done.title", "inq.done.body", "inq.done.duplicate", "inq.done.more", "inq.done.home", "inq.done.back",
  "inq.pop.title", "inq.pop.max", "inq.pop.ok", "inq.pop.change",
  "inq.err.WECHAT_REQUIRED", "inq.err.CONSENT_REQUIRED", "inq.err.MOVE_IN_REQUIRED", "inq.err.STAY_REQUIRED",
  "inq.err.PEOPLE_REQUIRED", "inq.err.MESSAGE_REQUIRED", "inq.err.STAY_TOO_SHORT", "inq.err.STAY_TOO_SHORT_one", "inq.err.PEOPLE_OVER_LIMIT", "inq.err.PEOPLE_OVER_LIMIT_one",
  "inq.err.STORE_CHOICE_REQUIRED", "inq.err.STORE_CHOICE_INVALID", "inq.err.CONSENT_VERSION_CHANGED", "inq.err.MOVE_IN_INVALID",
  "inq.err.LISTING_NOT_FOUND", "inq.err.TARGET_NOT_FOUND", "inq.err.SOLD_OUT", "inq.err.LAND_ONLY",
  "inq.date", "inq.tourPeople", "inq.err.DATE_REQUIRED", "inq.err.DATE_INVALID", "inq.err.PEOPLE_OVER_CAPACITY", "inq.err.PEOPLE_OVER_CAPACITY_one", "inq.err.PEOPLE_UNDER_MIN",
  "travel.peopleRange", "travel.peopleMin", "travel.peopleMax",
  "sell.intro", "sell.cat", "sell.cond", "sell.itemTitle", "sell.price", "sell.defect", "sell.defectPh", "sell.desc", "sell.descPh",
  "shop.cat.living", "shop.cond.USED", "shop.cond.NEW",
  "inq.err.SELL_TITLE_REQUIRED", "inq.err.SELL_PRICE_REQUIRED", "inq.err.DEFECT_REQUIRED",
  "sell.photos", "sell.photosHint", "sell.photoAdd", "sell.photoAlt", "sell.photoRemove", "sell.photoUploading", "sell.photoFailed",
  "inq.err.PHOTO_UPLOADING", "inq.err.PHOTO_FAILED", "inq.err.PHOTO_TOO_LARGE", "inq.err.PHOTO_TYPE", "inq.err.PHOTO_UNREADABLE",
  "inq.err.PHOTO_UNAVAILABLE", "inq.err.PHOTO_TOKEN_INVALID", "inq.err.TOO_MANY_PHOTOS",
  "find.intro", "find.section", "find.filled", "find.brand", "find.brandPh", "find.title", "find.titlePh", "find.qty", "find.code", "find.codePh",
  "find.maxPrice", "find.neededBy", "find.neededByPh", "find.pickup", "find.pickup.none", "find.pickup.meet", "find.pickup.deliver", "find.pickup.either",
  "find.link", "find.linkPh", "find.notes", "find.notesPh", "find.contact", "find.contactHint", "find.phone", "find.phonePh",
  "inq.err.CONTACT_REQUIRED", "inq.err.PHONE_FORMAT", "inq.err.FIND_TOO_FEW", "inq.err.FIND_LINK_INVALID", "inq.err.FIND_QTY", "inq.err.FIND_PRICE",
  "inq.err.CATEGORY_NOT_ALLOWED", "inq.done.bodyPhone",
  "partner.sector", "partner.sectorPh", "partner.sector.real_estate", "partner.sector.goods", "partner.sector.travel_agency", "partner.sector.lodging",
  "partner.sector.food", "partner.sector.beauty", "partner.sector.living_service", "partner.sector.other", "partner.name", "partner.message",
  "partner.messagePh", "partner.photos", "partner.contact", "partner.contactHint", "partner.email", "partner.emailPh", "partner.submit",
  "inq.err.CONTACTS_TOO_FEW", "inq.err.EMAIL_FORMAT", "inq.err.SECTOR_REQUIRED", "inq.done.bodyPartner",
  "detail.extraOk", "detail.extraNo", "detail.penalty", "auth.wechatIdHint",
  "err.RATE_LIMITED", "err.WECHAT_ID_FORMAT", "err.VALIDATION", "err.BAD_ORIGIN", "err.NETWORK", "err.UNKNOWN",
] as const satisfies readonly MsgKey[];

export type InquiryStrings = Record<(typeof INQUIRY_KEYS)[number], string>;

/** listing rental terms as the form needs them (money already formatted on the server) */
export interface InquiryTerms {
  minMonths: number | null;
  maxPeople: number | null;
  extraOk: boolean | null;
  extraFee: string | null;
  penalty: string | null;
}

/** travel product group size (TOUR inquiries) */
export interface TourLimits {
  minPeople: number | null;
  capacity: number | null;
  /** travel product of a registered agency (2026-12-09): the agency contacts the customer and gets the contact data */
  agencyName?: string | null;
  /** cancellation / refund policy lines in the page language (setting travel.booking.policy) */
  policy?: string[] | null;
}
