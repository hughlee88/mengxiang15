"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import type { Locale } from "@/i18n";
import { PIN_LENGTH, isLoginPinFormat, isNewPinFormat } from "@/lib/pin-rules";
import type { AUTH_KEYS } from "./auth-keys";

type S = Record<(typeof AUTH_KEYS)[number], string>;

const KNOWN_ERRORS = new Set([
  "INVALID_CREDENTIALS", "ACCOUNT_LOCKED", "RATE_LIMITED", "WECHAT_ID_FORMAT", "WECHAT_ID_TAKEN", "PIN_FORMAT", "PIN_WEAK", "VALIDATION", "BAD_ORIGIN",
  "WRONG_CURRENT_PIN", "PIN_SAME",
]);

interface Me {
  role: string;
  nickname: string | null;
  wechatId: string | null;
  /** PIN from before the 6-digit rule: a new 6-digit PIN must be set first (the server closes every other customer API) */
  mustChangePin?: boolean;
}

/** ?next=/<locale>/… (same-site path only): back to the page that asked for login (마이페이지, ♡) */
function nextPath(locale: Locale): string | null {
  const next = new URLSearchParams(window.location.search).get("next");
  return next && next.startsWith(`/${locale}/`) && !next.startsWith("//") ? next : null;
}

async function post(path: string, body?: unknown): Promise<{ ok: true; data: unknown } | { ok: false; code: string }> {
  try {
    const r = await fetch(path, {
      method: "POST",
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "same-origin",
    });
    const j = await r.json().catch(() => null);
    if (r.ok) return { ok: true, data: j?.data };
    return { ok: false, code: j?.error?.code ?? "UNKNOWN" };
  } catch {
    return { ok: false, code: "NETWORK" };
  }
}

export function CustomerAuth({ locale, s }: { locale: Locale; s: S }) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [me, setMe] = useState<Me | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  /** voluntary PIN change form open (forced when me.mustChangePin) */
  const [pinOpen, setPinOpen] = useState(false);
  const [pinOk, setPinOk] = useState(false);

  useEffect(() => {
    fetch("/api/auth/me", { credentials: "same-origin" })
      .then((r) => r.json())
      .then((j) => setMe(j?.data?.user?.role === "CUSTOMER" ? j.data.user : null))
      .catch(() => {});
  }, []);

  const errText = (code: string) => (KNOWN_ERRORS.has(code) || code === "NETWORK" ? s[`err.${code}` as keyof S] : s["err.UNKNOWN"]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const wechatId = String(fd.get("wechatId") ?? "").trim();
    const pin = String(fd.get("pin") ?? "");
    const nickname = String(fd.get("nickname") ?? "").trim();
    const phone = String(fd.get("phone") ?? "").trim();
    if (!wechatId || !pin || (mode === "register" && !nickname)) {
      setErr(s["err.required"]);
      return;
    }
    // login: PINs set before 2026-12-10 may have 4–6 digits; new PINs exactly 6
    if (mode === "login" ? !isLoginPinFormat(pin) : !isNewPinFormat(pin)) {
      setErr(s["err.PIN_FORMAT"]);
      return;
    }
    setBusy(true);
    setErr(null);
    const r =
      mode === "login"
        ? await post("/api/auth/customer/login", { wechatId, pin })
        : await post("/api/auth/customer/register", { wechatId, nickname, pin, ...(phone ? { phone } : {}) });
    setBusy(false);
    if (!r.ok) {
      setErr(errText(r.code));
      return;
    }
    const user = (r.data as { user: Me }).user;
    // an old (4–5 digit or pre-rule) PIN: stay here and set the new PIN first, then go on
    const next = user.mustChangePin ? null : nextPath(locale);
    if (next) {
      window.location.assign(next);
      return;
    }
    setMe(user);
  }

  async function changePin(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const currentPin = String(fd.get("currentPin") ?? "");
    const newPin = String(fd.get("newPin") ?? "");
    const newPin2 = String(fd.get("newPin2") ?? "");
    if (!currentPin || !newPin || !newPin2) return setErr(s["err.required"]);
    if (!isNewPinFormat(newPin)) return setErr(s["err.PIN_FORMAT"]);
    if (newPin !== newPin2) return setErr(s["err.PIN_MISMATCH"]);
    setBusy(true);
    setErr(null);
    const r = await post("/api/auth/customer/pin", { currentPin, newPin });
    setBusy(false);
    if (!r.ok) return setErr(errText(r.code));
    const forced = !!me?.mustChangePin;
    setPinOpen(false);
    setPinOk(true);
    const next = forced ? nextPath(locale) : null;
    if (next) {
      window.location.assign(next);
      return;
    }
    setMe((r.data as { user: Me }).user);
  }

  if (me && (me.mustChangePin || pinOpen)) {
    const forced = !!me.mustChangePin;
    return (
      <div style={{ display: "grid", gap: 12 }}>
        <h2 style={{ fontSize: 17, margin: 0 }}>{s["auth.pinChangeTitle"]}</h2>
        {forced && <p className="msg-err" role="alert" style={{ margin: 0 }}>{s["auth.pinChangeForced"]}</p>}
        <form className="f" onSubmit={changePin} noValidate>
          {/* hidden username so password managers attach the new PIN to the right account */}
          <input type="text" name="username" autoComplete="username" value={me.wechatId ?? ""} readOnly hidden />
          <label>
            {s["auth.pinCurrent"]} *
            <input name="currentPin" type="password" inputMode="numeric" maxLength={PIN_LENGTH} required autoComplete="current-password" />
          </label>
          <label>
            {s["auth.pinNew"]} *
            <input
              name="newPin" type="password" inputMode="numeric" pattern={`\\d{${PIN_LENGTH}}`} minLength={PIN_LENGTH} maxLength={PIN_LENGTH} required
              autoComplete="new-password" aria-describedby="newpin-hint"
            />
            <span className="fine" id="newpin-hint">{s["auth.pinHint"]}</span>
          </label>
          <label>
            {s["auth.pinNew2"]} *
            <input name="newPin2" type="password" inputMode="numeric" pattern={`\\d{${PIN_LENGTH}}`} minLength={PIN_LENGTH} maxLength={PIN_LENGTH} required autoComplete="new-password" />
          </label>
          {err && <p className="msg-err" role="alert" style={{ margin: 0 }}>{err}</p>}
          <button type="submit" className="go" disabled={busy}>{busy ? s["auth.submitting"] : s["auth.pinChangeSubmit"]}</button>
          {!forced && (
            <button type="button" className="go alt" onClick={() => { setPinOpen(false); setErr(null); }}>
              {s["auth.cancel"]}
            </button>
          )}
        </form>
        <button
          type="button"
          className="lnk"
          onClick={async () => {
            await post("/api/auth/logout");
            setMe(null);
            setPinOpen(false);
            setErr(null);
          }}
        >
          {s["auth.logout"]}
        </button>
      </div>
    );
  }

  if (me) {
    return (
      <div style={{ display: "grid", gap: 12 }}>
        <p className="msg-ok" role="status">{s["auth.loggedIn"].replace("{name}", me.nickname || me.wechatId || "")}</p>
        {pinOk && <p className="msg-ok" role="status" style={{ margin: 0 }}>{s["auth.pinChanged"]}</p>}
        <Link className="go" href={`/${locale}`}>{s["auth.goHome"]}</Link>
        <button type="button" className="go alt" onClick={() => { setPinOpen(true); setPinOk(false); setErr(null); }}>
          {s["auth.pinChangeOpen"]}
        </button>
        <button
          type="button"
          className="go alt"
          onClick={async () => {
            await post("/api/auth/logout");
            setMe(null);
          }}
        >
          {s["auth.logout"]}
        </button>
      </div>
    );
  }

  return (
    <div style={{ display: "grid", gap: 12 }}>
      <p className="fine" style={{ margin: 0 }}>{s["auth.intro"]}</p>
      <div className="seg" role="group">
        <button type="button" aria-pressed={mode === "login"} onClick={() => { setMode("login"); setErr(null); }}>
          {s["auth.tabLogin"]}
        </button>
        <button type="button" aria-pressed={mode === "register"} onClick={() => { setMode("register"); setErr(null); }}>
          {s["auth.tabRegister"]}
        </button>
      </div>
      <form className="f" onSubmit={submit} noValidate>
        <label>
          {s["auth.wechatId"]} *
          <input name="wechatId" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={40} required aria-describedby={mode === "register" ? "wid-hint" : undefined} />
          {mode === "register" && <span className="fine" id="wid-hint">{s["auth.wechatIdHint"]}</span>}
        </label>
        {mode === "register" && (
          <label>
            {s["auth.nickname"]} *
            <input name="nickname" maxLength={30} placeholder={s["auth.nicknamePlaceholder"]} autoComplete="nickname" required />
          </label>
        )}
        <label>
          {s["auth.pin"]} *
          <input
            name="pin" type="password" inputMode="numeric" pattern={mode === "register" ? `\\d{${PIN_LENGTH}}` : undefined} maxLength={PIN_LENGTH} required
            autoComplete={mode === "login" ? "current-password" : "new-password"} aria-describedby="pin-hint"
          />
          <span className="fine" id="pin-hint">{mode === "register" ? s["auth.pinHint"] : s["auth.pinNotice"]}</span>
        </label>
        {mode === "register" && (
          <label>
            {s["auth.phone"]}
            <input name="phone" type="tel" inputMode="tel" maxLength={30} autoComplete="tel" />
          </label>
        )}
        {err && <p className="msg-err" role="alert" style={{ margin: 0 }}>{err}</p>}
        <button type="submit" className="go" disabled={busy}>
          {busy ? s["auth.submitting"] : mode === "login" ? s["auth.submitLogin"] : s["auth.submitRegister"]}
        </button>
      </form>
    </div>
  );
}
