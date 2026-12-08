"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { api, ApiErr, type Me } from "./api";
import { PASSWORD_PAGE } from "./labels";

export function StaffLogin() {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const email = String(fd.get("email") ?? "").trim();
    const password = String(fd.get("password") ?? "");
    if (!email || !password) {
      setErr("이메일과 비밀번호를 입력하세요.");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const d = await api<{ user: Me }>("/api/auth/login", { method: "POST", json: { email, password } });
      // password set by the operator (new account / reset) → change it first
      window.location.replace(d.user.mustChangePassword ? PASSWORD_PAGE : "/admin");
    } catch (e) {
      setBusy(false);
      setErr(e instanceof ApiErr ? (e.code === "VALIDATION" ? "이메일 형식을 확인하세요." : e.message) : "로그인에 실패했습니다.");
    }
  }
  return (
    <main className="login-box" id="main">
      <h1 style={{ fontSize: 22 }}>梦想15分钟 관리자 로그인</h1>
      <p className="fine">플랫폼 운영자 · 공인중개사 · 통역원 · QR 매장 계정으로 로그인합니다.</p>
      <form className="f" onSubmit={submit} noValidate>
        <label>
          이메일
          <input name="email" type="email" autoComplete="username" required autoCapitalize="none" spellCheck={false} />
        </label>
        <label>
          비밀번호
          <input name="password" type="password" autoComplete="current-password" required />
        </label>
        {err && <p className="msg-err" role="alert" style={{ margin: 0 }}>{err}</p>}
        <button className="go alt" type="submit" disabled={busy}>{busy ? "확인 중…" : "로그인"}</button>
      </form>
      <p className="fine" style={{ marginTop: 16 }}><Link href="/zh-CN">고객 화면으로</Link></p>
    </main>
  );
}
