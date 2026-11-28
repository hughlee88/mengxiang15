import type { MsgKey } from "@/i18n";

/** Strings passed to the client <CustomerAuth> (kept out of the "use client" module so the server can read it). */
export const AUTH_KEYS = [
  "auth.intro", "auth.tabLogin", "auth.tabRegister", "auth.wechatId", "auth.wechatIdHint", "auth.pin", "auth.pinHint",
  "auth.nickname", "auth.nicknamePlaceholder", "auth.phone", "auth.submitLogin", "auth.submitRegister", "auth.submitting",
  "auth.loggedIn", "auth.logout", "auth.goHome", "auth.pinNotice",
  "err.INVALID_CREDENTIALS", "err.ACCOUNT_LOCKED", "err.RATE_LIMITED", "err.WECHAT_ID_FORMAT", "err.WECHAT_ID_TAKEN",
  "err.PIN_FORMAT", "err.PIN_WEAK", "err.VALIDATION", "err.BAD_ORIGIN", "err.NETWORK", "err.UNKNOWN", "err.required",
] as const satisfies readonly MsgKey[];
