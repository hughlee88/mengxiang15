/** i18n keys of the 添加到桌面 button + help sheet (shared by the server wrapper and the client component). */
export const A2HS_KEYS = [
  "a2hs.button", "a2hs.buttonLabel", "a2hs.title", "a2hs.lead",
  "a2hs.ios.1", "a2hs.ios.2", "a2hs.ios.3",
  "a2hs.iosOther.1", "a2hs.iosOther.2", "a2hs.iosOther.note",
  "a2hs.wechat.1", "a2hs.wechat.2ios", "a2hs.wechat.2android", "a2hs.wechat.3", "a2hs.wechat.note",
  "a2hs.inapp.1", "a2hs.inapp.2", "a2hs.inapp.note",
  "a2hs.android.1", "a2hs.android.2", "a2hs.android.3", "a2hs.android.note",
  "a2hs.close", "a2hs.never", "a2hs.ok",
] as const;
export type A2hsKey = (typeof A2HS_KEYS)[number];
