"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import type { Locale } from "@/i18n";
import type { AUTH_KEYS } from "./auth-keys";

type S = Record<(typeof AUTH_KEYS)[number], string>;

const KNOWN_ERRORS = new Set(["INVALID_CREDENTIALS", "ACCOUNT_LOCKED", "RATE_LIMITED", "WECHAT_ID_FORMAT", "WECHAT_ID_TAKEN", "PIN_FORMAT", "PIN_WEAK", "VALIDATION", "BAD_ORIGIN"]);

interface Me {
  role: string;
  nickname: string | null;
  wechatId: string | null;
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
    if (!/^\d{4,6}$/.test(pin)) {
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
    // ?next=/<locale>/… (same-site path only): back to the page that asked for login (마이페이지, ♡)
    const next = new URLSearchParams(window.location.search).get("next");
    if (next && next.startsWith(`/${locale}/`) && !next.startsWith("//")) {
      window.location.assign(next);
      return;
    }
    setMe((r.data as { user: Me }).user);
  }

  if (me) {
    return (
      <div style={{ display: "grid", gap: 12 }}>
        <p className="msg-ok" role="status">{s["auth.loggedIn"].replace("{name}", me.nickname || me.wechatId || "")}</p>
        <Link className="go" href={`/${locale}`}>{s["auth.goHome"]}</Link>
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
            name="pin" type="password" inputMode="numeric" pattern="\d{4,6}" maxLength={6} required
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
