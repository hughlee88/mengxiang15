import type { MsgKey } from "@/i18n";

/** Strings passed to the client <InquiryForm> (kept out of the "use client" module so the server can pick them). */
export const INQUIRY_KEYS = [
  "inq.close", "inq.loading", "inq.requiredMark", "inq.wechatId", "inq.wechatIdPh", "inq.name", "inq.phone", "inq.moveIn",
  "inq.stay", "inq.stayByMonths", "inq.stayByDays", "inq.stayMonthsUnit", "inq.stayDaysUnit", "inq.stayMin", "inq.people",
  "inq.peopleValue", "inq.peopleMax", "inq.peopleOverOk", "inq.message", "inq.messageAsk", "inq.messageAskPh",
  "inq.store.title", "inq.store.hint", "inq.store.code", "inq.store.photo",
  "inq.consent", "inq.consentMore", "inq.consentLess", "inq.consentVersion", "inq.consentFull",
  "inq.submit", "inq.submitAsk", "inq.submitting", "inq.done.title", "inq.done.body", "inq.done.duplicate", "inq.done.more",
  "inq.pop.title", "inq.pop.max", "inq.pop.ok", "inq.pop.change",
  "inq.err.WECHAT_REQUIRED", "inq.err.CONSENT_REQUIRED", "inq.err.MOVE_IN_REQUIRED", "inq.err.STAY_REQUIRED",
  "inq.err.PEOPLE_REQUIRED", "inq.err.MESSAGE_REQUIRED", "inq.err.STAY_TOO_SHORT", "inq.err.PEOPLE_OVER_LIMIT",
  "inq.err.STORE_CHOICE_REQUIRED", "inq.err.STORE_CHOICE_INVALID", "inq.err.CONSENT_VERSION_CHANGED", "inq.err.MOVE_IN_INVALID",
  "inq.err.LISTING_NOT_FOUND",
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
