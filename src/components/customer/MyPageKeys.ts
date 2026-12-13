import type { MsgKey } from "@/i18n";

/** Strings passed to the client <MyPage> (kept out of the "use client" module so the server can pick them). */
export const MYPAGE_KEYS = [
  "inq.done.ref", "me.title", "me.tabFav", "me.tabInq", "me.tabOrders", "me.loginNeeded", "me.loginBtn", "me.hello", "me.loading", "me.error", "me.retry",
  "me.emptyFav", "me.emptyInq", "me.emptyOrders", "me.unavailable", "me.remove", "me.removeOf",
  "me.type.listing", "me.type.shop", "me.type.tour", "me.type.travel", "me.type.partner",
  "me.kind.RENT", "me.kind.ESTATE", "me.kind.ASK", "me.kind.SHOP", "me.kind.TOUR", "me.kind.AD", "me.kind.LAND_REPORT", "me.kind.SELL_REQUEST", "me.kind.FIND_REQUEST",
  "me.inqStatus.NEW", "me.inqStatus.CONTACTED", "me.inqStatus.CONTRACTED", "me.inqStatus.CLOSED",
  "me.resubmit", "me.resubmitOf", "me.cantResubmit", "me.submittedAt", "me.moveIn", "me.stayMonths", "me.stayMonths_one", "me.stayDays", "me.stayDays_one", "me.people", "me.people_one", "me.date", "me.noTarget",
  "me.orderStatus.PENDING_PAYMENT", "me.orderStatus.PAID", "me.orderStatus.FULFILLED", "me.orderStatus.CLOSED", "me.orderStatus.CANCELLED",
  "me.orderStatus.REFUNDED", "me.orderStatus.PARTIALLY_REFUNDED",
  "me.orderNo", "me.qty", "me.serviceDate", "me.refund", "me.orderedAt", "me.ordersNote",
  "price.perMonth", "price.deposit", "price.rentNegotiable", "price.saleNegotiable", "price.negotiable", "auth.logout",
] as const satisfies readonly MsgKey[];

export type MyPageStrings = Record<(typeof MYPAGE_KEYS)[number], string>;

/** <FavoriteButton> strings */
export const FAVORITE_KEYS = ["fav.add", "fav.saved", "fav.login", "fav.err"] as const satisfies readonly MsgKey[];
export type FavoriteStrings = Record<(typeof FAVORITE_KEYS)[number], string>;
