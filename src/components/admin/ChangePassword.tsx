"use client";

import { useState, type FormEvent } from "react";
import { PASSWORD_RULES_KO, checkPasswordRules } from "@/lib/password-rules";
import { api, ApiErr, type Me } from "./api";
import { useMe } from "./StaffShell";

/**
 * /admin/password — change own password.
 *  forced (me.mustChangePassword): the operator set the password (new account / reset) → must change it before using
 *  the app; after the change the user goes to their first screen. Otherwise: normal self-service change.
 * The server (POST /api/auth/password) checks everything again; other devices are logged out after a change.
 */
export function ChangePassword() {
  const me = useMe();
  const forced = !!me.mustChangePassword;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const currentPassword = String(fd.get("current") ?? "");
    const newPassword = String(fd.get("next") ?? "");
    const again = String(fd.get("again") ?? "");
    setOk(null);
    if (!currentPassword || !newPassword || !again) return setErr("세 칸을 모두 입력하세요.");
    if (newPassword !== again) return setErr("새 비밀번호 두 칸이 서로 다릅니다. 같게 입력하세요.");
    if (newPassword === currentPassword) return setErr("새 비밀번호는 지금 비밀번호와 달라야 합니다.");
    const rule = checkPasswordRules(newPassword, me.email);
    if (!rule.ok) return setErr(rule.message);
    setBusy(true);
    setErr(null);
    try {
      await api<{ user: Me }>("/api/auth/password", { method: "POST", json: { currentPassword, newPassword } });
      if (forced) {
        window.location.replace("/admin");
        return;
      }
      form.reset();
      setBusy(false);
      setOk("비밀번호를 바꿨습니다. 다른 기기에서는 새 비밀번호로 다시 로그인하세요.");
    } catch (x) {
      setBusy(false);
      setErr(x instanceof ApiErr ? (x.code === "VALIDATION" ? "입력값을 확인하세요." : x.message) : "비밀번호를 바꾸지 못했습니다.");
    }
  }

  return (
    <section className="login-box" style={{ marginTop: 20 }} aria-labelledby="pw-title">
      <h1 id="pw-title" style={{ fontSize: 22 }}>{forced ? "비밀번호를 바꿔 주세요" : "비밀번호 변경"}</h1>
      {forced ? (
        <p>지금 비밀번호는 운영자가 정해 준 비밀번호입니다. 앱을 쓰기 전에 나만 아는 새 비밀번호로 바꿔 주세요.</p>
      ) : (
        <p className="fine">비밀번호를 바꾸면 다른 기기에서는 로그아웃됩니다.</p>
      )}
      <form className="f" onSubmit={submit} noValidate>
        <label>
          지금 비밀번호
          <input name="current" type="password" autoComplete="current-password" required maxLength={200} />
        </label>
        <label>
          새 비밀번호
          <input name="next" type="password" autoComplete="new-password" required maxLength={200} aria-describedby="pw-rules" />
        </label>
        <label>
          새 비밀번호 한 번 더
          <input name="again" type="password" autoComplete="new-password" required maxLength={200} />
        </label>
        <div id="pw-rules" className="fine">
          새 비밀번호 규칙
          <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
            {PASSWORD_RULES_KO.map((r) => <li key={r}>{r}</li>)}
            <li>지금 비밀번호와 다르게</li>
          </ul>
        </div>
        {err && <p className="msg-err" role="alert" style={{ margin: 0 }}>{err}</p>}
        {ok && <p className="msg-ok" role="status" style={{ margin: 0 }}>{ok}</p>}
        <button className="go alt" type="submit" disabled={busy}>{busy ? "바꾸는 중…" : "비밀번호 바꾸기"}</button>
      </form>
    </section>
  );
}
