/**
 * "添加到桌面" (add to home screen) — which help the customer gets on this browser. Pure (UA string in, kind out) so it
 * is unit-tested; the client component (InstallButton) feeds it navigator values once mounted.
 *
 *  - standalone  already opened from the home-screen icon → no button
 *  - desktop     no button (the feature is for phones)
 *  - wechat      WeChat in-app browser: it cannot add to the home screen itself → "···" → open in the browser first
 *  - inapp       other Chinese in-app browsers (QQ app, Weibo, Alipay, Douyin, DingTalk …) → same "open in browser" help
 *  - ios-safari  Safari on iPhone / iPad → Share → 添加到主屏幕 → 添加
 *  - ios-other   Chrome / Firefox / Edge … on iOS: the share sheet has 添加到主屏幕 since iOS 16.4, else open in Safari
 *  - android     any Android browser: the native prompt when the browser fired `beforeinstallprompt` (Chrome, Edge,
 *                Samsung), otherwise menu steps (Huawei / MIUI / vivo / OPPO / QQ浏览器 / UC: wording varies)
 */
export type InstallEnv = "standalone" | "desktop" | "wechat" | "inapp" | "ios-safari" | "ios-other" | "android";

export type InstallEnvInput = {
  ua: string;
  /** navigator.maxTouchPoints — iPadOS 13+ Safari reports a Mac UA; touch points tell it apart */
  maxTouchPoints?: number;
  /** display-mode: standalone / fullscreen / minimal-ui matched, or iOS navigator.standalone */
  standalone?: boolean;
};

const IN_APP = /\bQQ\/|Weibo|AlipayClient|aweme|BytedanceWebview|DingTalk|Lark\//i;

export function isIOS(ua: string, maxTouchPoints = 0): boolean {
  if (/iPhone|iPad|iPod/.test(ua)) return true;
  return /Macintosh/.test(ua) && maxTouchPoints > 1;
}

export function detectInstallEnv({ ua, maxTouchPoints = 0, standalone = false }: InstallEnvInput): InstallEnv {
  if (standalone) return "standalone";
  if (/MicroMessenger/i.test(ua)) return "wechat";
  const ios = isIOS(ua, maxTouchPoints);
  const android = /Android/i.test(ua);
  if (!ios && !android) return "desktop";
  if (IN_APP.test(ua)) return "inapp";
  if (android) return "android";
  // iOS: every engine is WebKit; third-party browsers add their own token
  return /CriOS|FxiOS|EdgiOS|OPiOS|YaBrowser|MQQBrowser|UCBrowser|baiduboxapp|Quark|SogouMobileBrowser|GSA\//.test(ua) ? "ios-other" : "ios-safari";
}

/** localStorage key: "不再提示" hides the button for HIDE_DAYS; sessionStorage key: dismissed the native prompt */
export const INSTALL_HIDE_KEY = "m15_a2hs_hide";
export const INSTALL_SESSION_KEY = "m15_a2hs_session";
export const INSTALL_HIDE_DAYS = 30;

/** Cookie remembering the customer's language for "/" (manifest start_url) — read by src/proxy.ts. */
export const LANG_COOKIE = "m15_lang";

/**
 * Inline (first thing in <body>) so `beforeinstallprompt` is never missed before React hydrates: Chrome / Edge /
 * Samsung Internet fire it early. The event is kept for the button (window.__m15bip, read by AddToHomeButton) and
 * preventDefault() stops Chrome's own mini-infobar — the 添加到桌面 button is the one, non-intrusive entry point.
 */
export const BIP_CAPTURE =
  "addEventListener('beforeinstallprompt',function(e){e.preventDefault();window.__m15bip=e;dispatchEvent(new Event('m15bip'))});" +
  "addEventListener('appinstalled',function(){window.__m15bip=null;dispatchEvent(new Event('m15bip'))});";
