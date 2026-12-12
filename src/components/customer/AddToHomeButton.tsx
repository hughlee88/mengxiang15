"use client";

import { useId, useState, useSyncExternalStore } from "react";
import type { Locale } from "@/i18n";
import {
  detectInstallEnv, isIOS, INSTALL_HIDE_DAYS, INSTALL_HIDE_KEY, INSTALL_SESSION_KEY, LANG_COOKIE, type InstallEnv,
} from "@/lib/install-env";
import type { A2hsKey } from "./a2hs-keys";
import { Modal } from "./Sheet";
import { IconAddHome, IconClose, IconShareIOS } from "./icons";

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};
declare global {
  interface Window {
    __m15bip?: InstallPromptEvent | null;
  }
}

const STANDALONE_MQ = "(display-mode: standalone), (display-mode: fullscreen), (display-mode: minimal-ui)";
const noop = () => () => {};

function readEnv(): InstallEnv {
  const nav = navigator as Navigator & { standalone?: boolean };
  return detectInstallEnv({
    ua: nav.userAgent,
    maxTouchPoints: nav.maxTouchPoints,
    standalone: nav.standalone === true || window.matchMedia?.(STANDALONE_MQ).matches === true,
  });
}

function readStoredHide(): boolean {
  try {
    if (sessionStorage.getItem(INSTALL_SESSION_KEY)) return true;
    const until = Number(localStorage.getItem(INSTALL_HIDE_KEY) ?? 0);
    return until > Date.now();
  } catch {
    return false; // storage blocked (private mode in old WebViews): just keep the button
  }
}

function store(kind: "session" | "days", days = INSTALL_HIDE_DAYS) {
  try {
    if (kind === "session") sessionStorage.setItem(INSTALL_SESSION_KEY, "1");
    else localStorage.setItem(INSTALL_HIDE_KEY, String(Date.now() + days * 864e5));
  } catch {
    /* storage blocked — the in-memory state still hides the button for this page */
  }
}

const subscribeBip = (cb: () => void) => {
  window.addEventListener("m15bip", cb);
  return () => window.removeEventListener("m15bip", cb);
};

/** Help steps per browser (keys into the a2hs.* strings). */
function steps(env: InstallEnv, ios: boolean): { lead?: A2hsKey; list: A2hsKey[]; note?: A2hsKey } {
  switch (env) {
    case "ios-safari":
      return { list: ["a2hs.ios.1", "a2hs.ios.2", "a2hs.ios.3"] };
    case "ios-other":
      return { list: ["a2hs.iosOther.1", "a2hs.iosOther.2"], note: "a2hs.iosOther.note" };
    case "wechat":
      return { lead: "a2hs.wechat.note", list: ["a2hs.wechat.1", ios ? "a2hs.wechat.2ios" : "a2hs.wechat.2android", "a2hs.wechat.3"] };
    case "inapp":
      return { lead: "a2hs.inapp.note", list: ["a2hs.inapp.1", "a2hs.inapp.2", "a2hs.wechat.3"] };
    default:
      return { list: ["a2hs.android.1", "a2hs.android.2", "a2hs.android.3"], note: "a2hs.android.note" };
  }
}

/**
 * 添加到桌面 / 홈 화면에 추가 — puts a shortcut of the site on the phone's home screen, as far as the browser allows:
 *  - opened from the home screen already, or a desktop browser → nothing rendered (CSS hides it before hydration too)
 *  - the browser fired `beforeinstallprompt` (Android Chrome / Edge / Samsung; captured early by BIP_CAPTURE) → native
 *    install prompt; accepted → hidden, dismissed → hidden for this browser session
 *  - otherwise a bottom sheet with the steps for this browser (iOS Safari, other iOS browsers, WeChat / in-app
 *    browsers, other Android browsers). "不再提示" hides the button for 30 days.
 * Clicking also stores the page language (m15_lang cookie) so the icon's start_url "/" reopens this language.
 */
export function AddToHomeButton({ locale, s }: { locale: Locale; s: Record<A2hsKey, string> }) {
  // null on the server / before hydration: render the button and let CSS (.a2hs-row media queries) hide it
  const env = useSyncExternalStore<InstallEnv | null>(noop, readEnv, () => null);
  const storedHide = useSyncExternalStore(noop, readStoredHide, () => false);
  const bip = useSyncExternalStore(subscribeBip, () => window.__m15bip ?? null, () => null);
  const [hidden, setHidden] = useState(false);
  const [open, setOpen] = useState(false);
  const titleId = useId();

  if (hidden || storedHide || env === "standalone" || env === "desktop") return null;

  function rememberLang() {
    const secure = location.protocol === "https:" ? "; secure" : "";
    document.cookie = `${LANG_COOKIE}=${locale}; path=/; max-age=${400 * 24 * 3600}; samesite=lax${secure}`;
  }

  async function onClick() {
    rememberLang();
    if (bip) {
      try {
        await bip.prompt();
        const { outcome } = await bip.userChoice;
        window.__m15bip = null;
        if (outcome === "accepted") store("days", 365);
        else store("session");
        setHidden(true);
        return;
      } catch {
        // prompt() can only be used once; fall through to the manual steps
        window.__m15bip = null;
      }
    }
    setOpen(true);
  }

  const close = () => setOpen(false);
  const never = () => {
    store("days");
    setOpen(false);
    setHidden(true);
  };
  const ios = typeof navigator !== "undefined" && isIOS(navigator.userAgent, navigator.maxTouchPoints);
  const help = steps(env ?? "android", ios);

  return (
    <div className="a2hs-row">
      <button type="button" className="a2hs" onClick={onClick} aria-label={s["a2hs.buttonLabel"]} aria-haspopup={bip ? undefined : "dialog"}>
        <span>
          <IconAddHome />
          {s["a2hs.button"]}
        </span>
      </button>
      <Modal open={open} onClose={close} labelledBy={titleId} className="sheet">
        <div className="sh">
          <div className="shh">
            <button type="button" className="ib" onClick={close} aria-label={s["a2hs.close"]}>
              <IconClose />
            </button>
            <b id={titleId}>{s["a2hs.title"]}</b>
          </div>
          <div className="sec a2hs-sh">
            <p className="a2hs-lead">{help.lead ? s[help.lead] : s["a2hs.lead"]}</p>
            <ol className="a2hs-steps">
              {help.list.map((k, i) => (
                <li key={k}>
                  <span>{s[k]}</span>
                  {i === 0 && (env === "ios-safari" || env === "ios-other") && (
                    <span className="a2hs-ic"><IconShareIOS /></span>
                  )}
                </li>
              ))}
            </ol>
            {help.note && <p className="fine">{s[help.note]}</p>}
            <div className="a2hs-act">
              <button type="button" className="pill" onClick={never}>{s["a2hs.never"]}</button>
              <button type="button" className="pill a2hs-ok" onClick={close}>{s["a2hs.ok"]}</button>
            </div>
          </div>
        </div>
      </Modal>
    </div>
  );
}
