"use client";

import { createContext, use, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { api, type Me } from "./api";
import { ROLE_KO } from "./labels";

const MeContext = createContext<Me | null>(null);
export function useMe(): Me {
  const me = use(MeContext);
  if (!me) throw new Error("useMe outside StaffShell");
  return me;
}

const STAFF_AREA_ROLES = ["ADMIN", "BROKER", "INTERPRETER"];

/** Staff area chrome: loads /api/auth/me, redirects to /admin/login when signed out, menus by permission. */
export function StaffShell({ current, need, children }: { current: "listings" | "editor" | "upload" | "contract"; need?: string; children: ReactNode }) {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  useEffect(() => {
    api<{ user: Me | null }>("/api/auth/me")
      .then((d) => {
        if (!d.user) window.location.replace("/admin/login");
        else setMe(d.user);
      })
      .catch(() => setMe(null));
  }, []);

  async function logout() {
    await api("/api/auth/logout", { method: "POST" }).catch(() => {});
    window.location.replace("/admin/login");
  }

  if (me === undefined) return <div className="empty" role="status">불러오는 중…</div>;
  if (me === null) return <div className="empty" role="alert">로그인 정보를 확인할 수 없습니다. <Link href="/admin/login">다시 로그인</Link></div>;
  if (!STAFF_AREA_ROLES.includes(me.role)) {
    return (
      <div className="empty" role="alert">
        <p>{ROLE_KO[me.role] ?? me.role} 계정은 이 화면을 쓸 수 없습니다.</p>
        <button className="mini" onClick={logout}>로그아웃</button>
      </div>
    );
  }
  const p = new Set(me.permissions);
  const allowed = !need || p.has(need);
  return (
    <MeContext value={me}>
      <header className="abar">
        <b>梦想15分钟 관리</b>
        <nav className="anav" aria-label="관리 메뉴">
          {p.has("listing:read") && (
            <Link href="/admin" aria-current={current === "listings" ? "page" : undefined}>매물 관리</Link>
          )}
          {p.has("listing:raw") && (
            <Link href="/admin/upload" aria-current={current === "upload" ? "page" : undefined}>자료 올리기</Link>
          )}
          {p.has("inquiry:read") && <span title="W2에서 제공">상담 관리 (준비 중)</span>}
          {p.has("store:manage") && <span title="W2에서 제공">QR 매장 (준비 중)</span>}
          {p.has("settlement:manage") && <span title="W4에서 제공">정산 (준비 중)</span>}
        </nav>
        <span className="sp" style={{ flex: 1 }} />
        <span className="who">{me.name ?? me.email} · {ROLE_KO[me.role]}</span>
        <button className="mini" onClick={logout}>로그아웃</button>
      </header>
      <main className="amain" id="main">
        {allowed ? children : <div className="empty" role="alert">이 계정은 이 화면을 쓸 수 없습니다. <Link href="/admin">매물 관리로</Link></div>}
      </main>
    </MeContext>
  );
}
