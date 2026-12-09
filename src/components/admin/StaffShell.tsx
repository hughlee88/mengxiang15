"use client";

import { createContext, use, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { api, type Me } from "./api";
import { CONTENT_TYPE_KO, PASSWORD_PAGE, ROLE_KO, contentSlugsFor } from "./labels";

const MeContext = createContext<Me | null>(null);
export function useMe(): Me {
  const me = use(MeContext);
  if (!me) throw new Error("useMe outside StaffShell");
  return me;
}

const STAFF_AREA_ROLES = ["ADMIN", "BROKER", "INTERPRETER", "STORE", "SELLER", "AGENCY", "ADVERTISER"];
/** QR 매장 사장님 accounts only ever see their own store page */
const STORE_HOME = "/admin/store";
/** 판매자·여행사·광고주 only see their own content menus (no 매물·자료·상담) */
const SUPPLIER_ROLES = ["SELLER", "AGENCY", "ADVERTISER"];
/** pages a supplier role may open (2026-12-09: travel agencies also handle their own travel inquiries and booking results) */
const SUPPLIER_PAGES: Record<string, readonly ShellPage[]> = {
  SELLER: ["content", "commerceown"],
  ADVERTISER: ["content", "commerceown"],
  AGENCY: ["content", "commerceown", "inquiries", "travelbookings"],
};

/** first content page of a role ("/admin/content/shop-items" …) */
export function contentHome(role: string) {
  return `/admin/content/${contentSlugsFor(role)[0] ?? "shop-items"}`;
}

export type ShellPage = "listings" | "properties" | "editor" | "upload" | "contract" | "inquiries" | "stores" | "store" | "content" | "approvals" | "agencies" | "settings" | "settlement" | "mysettlement" | "orders" | "commerce" | "ads" | "stats" | "commerceown" | "outbox" | "accounts" | "archive" | "password" | "travelbookings";

/**
 * Staff area chrome: loads /api/auth/me, redirects to /admin/login when signed out, menus by permission.
 * A user who must change an operator-set password (me.mustChangePassword) is sent to /admin/password and sees no menus
 * there (the server also refuses every other staff API with 403 PASSWORD_CHANGE_REQUIRED).
 */
export function StaffShell({ current, need, children }: { current: ShellPage; need?: string; children: ReactNode }) {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  useEffect(() => {
    api<{ user: Me | null }>("/api/auth/me")
      .then((d) => {
        if (!d.user) window.location.replace("/admin/login");
        else if (d.user.mustChangePassword && current !== "password") window.location.replace(PASSWORD_PAGE);
        else if (current === "password") setMe(d.user);
        else if (d.user.role === "STORE" && current !== "store") window.location.replace(STORE_HOME);
        else if (SUPPLIER_ROLES.includes(d.user.role) && !SUPPLIER_PAGES[d.user.role]?.includes(current)) window.location.replace(contentHome(d.user.role));
        else setMe(d.user);
      })
      .catch(() => setMe(null));
  }, [current]);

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
  if (me.mustChangePassword) {
    // first login with an operator-set password: only the change screen and logout
    return (
      <MeContext value={me}>
        <header className="abar">
          <b>梦想15分钟 관리</b>
          <span className="sp" style={{ flex: 1 }} />
          <span className="who">{me.name ?? me.email} · {ROLE_KO[me.role]}</span>
          <button className="mini" onClick={logout}>로그아웃</button>
        </header>
        <main className="amain" id="main">{current === "password" ? children : <div className="empty" role="status">이동하는 중…</div>}</main>
      </MeContext>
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
            <Link href="/admin" aria-current={current === "listings" || current === "properties" ? "page" : undefined}>매물 관리</Link>
          )}
          {p.has("listing:raw") && (
            <Link href="/admin/upload" aria-current={current === "upload" ? "page" : undefined}>자료 올리기</Link>
          )}
          {p.has("content:read") && (
            <Link href={contentHome(me.role)} aria-current={current === "content" ? "page" : undefined}>
              {SUPPLIER_ROLES.includes(me.role) ? contentSlugsFor(me.role).map((x) => CONTENT_TYPE_KO[x]).join("·") : "콘텐츠"}
            </Link>
          )}
          {p.has("content:approve") && (
            <Link href="/admin/approvals" aria-current={current === "approvals" ? "page" : undefined}>승인 대기</Link>
          )}
          {p.has("inquiry:read") && (
            <Link href="/admin/inquiries" aria-current={current === "inquiries" || current === "contract" ? "page" : undefined}>{me.role === "AGENCY" ? "예약 문의" : "상담 관리"}</Link>
          )}
          {p.has("travel_booking:read") && me.role === "AGENCY" && (
            <Link href="/admin/travel-bookings" aria-current={current === "travelbookings" ? "page" : undefined}>예약 실적·수수료</Link>
          )}
          {p.has("store:manage") && (
            <Link href="/admin/stores" aria-current={current === "stores" ? "page" : undefined}>QR 매장</Link>
          )}
          {p.has("agency:manage") && (
            <Link href="/admin/agencies" aria-current={current === "agencies" ? "page" : undefined}>여행사</Link>
          )}
          {p.has("store:read_own") && (
            <Link href={STORE_HOME} aria-current={current === "store" ? "page" : undefined}>내 매장</Link>
          )}
          {p.has("settlement:manage") && (
            <Link href="/admin/settlement" aria-current={current === "settlement" ? "page" : undefined}>부동산 정산</Link>
          )}
          {p.has("settlement:read_own") && (me.role === "BROKER" || me.role === "INTERPRETER") && (
            <Link href="/admin/settlement/mine" aria-current={current === "mysettlement" ? "page" : undefined}>내 정산</Link>
          )}
          {p.has("user:manage") && (
            <Link href="/admin/accounts" aria-current={current === "accounts" ? "page" : undefined}>사무소·직원 계정</Link>
          )}
          {p.has("feerules:write") && (
            <Link href="/admin/settings" aria-current={current === "settings" ? "page" : undefined}>설정</Link>
          )}
          {p.has("orders:manage") && (
            <>
              <Link href="/admin/orders" aria-current={current === "orders" ? "page" : undefined}>주문</Link>
              <Link href="/admin/commerce" aria-current={current === "commerce" ? "page" : undefined}>쇼핑·여행 정산</Link>
              {p.has("travel_booking:supervise") && (
                <Link href="/admin/travel-bookings" aria-current={current === "travelbookings" ? "page" : undefined}>여행사 실적·수수료</Link>
              )}
              <Link href="/admin/ads" aria-current={current === "ads" ? "page" : undefined}>광고비</Link>
            </>
          )}
          {p.has("stats:read") && <Link href="/admin/stats" aria-current={current === "stats" ? "page" : undefined}>통계</Link>}
          {p.has("outbox:read") && <Link href="/admin/outbox" aria-current={current === "outbox" ? "page" : undefined}>알림 발송함</Link>}
          {p.has("archive:manage") && <Link href="/admin/archive" aria-current={current === "archive" ? "page" : undefined}>원본 보관</Link>}
          {p.has("commerce:settlement_own") && (
            <Link href="/admin/commerce/own" aria-current={current === "commerceown" ? "page" : undefined}>내 정산</Link>
          )}
        </nav>
        <span className="sp" style={{ flex: 1 }} />
        <span className="who">{me.name ?? me.email} · {ROLE_KO[me.role]}</span>
        <Link className="mini" href={PASSWORD_PAGE} aria-current={current === "password" ? "page" : undefined}>비밀번호 변경</Link>
        <button className="mini" onClick={logout}>로그아웃</button>
      </header>
      <main className="amain" id="main">
        {allowed ? children : <div className="empty" role="alert">이 계정은 이 화면을 쓸 수 없습니다. <Link href={me.role === "STORE" ? STORE_HOME : SUPPLIER_ROLES.includes(me.role) ? contentHome(me.role) : "/admin"}>처음 화면으로</Link></div>}
      </main>
    </MeContext>
  );
}
