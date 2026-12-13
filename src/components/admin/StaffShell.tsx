"use client";

import { createContext, use, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, type Me } from "./api";
import { PASSWORD_PAGE, ROLE_KO } from "./labels";
import type { OpsTodo } from "@/server/ops/todo";
import { STORE_HOME, SUPPLIER_ROLES, contentHome, isCurrent, navBadges, navModel, type NavGroupKey, type NavItem, type ShellPage } from "./nav";

const MeContext = createContext<Me | null>(null);
export function useMe(): Me {
  const me = use(MeContext);
  if (!me) throw new Error("useMe outside StaffShell");
  return me;
}

/** 오늘 할 일 counts (ADMIN only; null while loading, on error and for other roles) — one GET /api/admin/todo per shown page */
const TodoContext = createContext<{ todo: OpsTodo | null; failed: boolean }>({ todo: null, failed: false });
export const useOpsTodo = () => use(TodoContext);

function useTodoFetch(enabled: boolean) {
  const [s, setS] = useState<{ todo: OpsTodo | null; failed: boolean }>({ todo: null, failed: false });
  // pages stay mounted hidden (Activity): effects re-run when the page is shown again → fresh counts after each navigation
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    api<OpsTodo>("/api/admin/todo")
      .then((todo) => live && setS({ todo, failed: false }))
      .catch(() => live && setS((x) => ({ todo: x.todo, failed: true })));
    return () => {
      live = false;
    };
  }, [enabled]);
  return s;
}

const STAFF_AREA_ROLES = ["ADMIN", "BROKER", "INTERPRETER", "STORE", "SELLER", "AGENCY", "ADVERTISER"];
/** pages a supplier role may open (2026-12-09: travel agencies also handle their own travel inquiries and booking results) */
const SUPPLIER_PAGES: Record<string, readonly ShellPage[]> = {
  SELLER: ["content", "commerceown", "myinfo"],
  ADVERTISER: ["content", "commerceown"],
  AGENCY: ["content", "commerceown", "inquiries", "travelbookings", "myinfo"],
};

export { contentHome, type ShellPage };

/**
 * Staff area chrome: loads /api/auth/me, redirects to /admin/login when signed out, menus by permission.
 * A user who must change an operator-set password (me.mustChangePassword) is sent to /admin/password and sees no menus
 * there (the server also refuses every other staff API with 403 PASSWORD_CHANGE_REQUIRED).
 */
export function StaffShell({ current, need, children }: { current: ShellPage; need?: string; children: ReactNode }) {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const todo = useTodoFetch(!!me && me.role === "ADMIN" && !me.mustChangePassword && current !== "password");
  useEffect(() => {
    api<{ user: Me | null }>("/api/auth/me")
      .then((d) => {
        if (!d.user) window.location.replace("/admin/login");
        else if (d.user.mustChangePassword && current !== "password") window.location.replace(PASSWORD_PAGE);
        else if (current === "password") setMe(d.user);
        else if (d.user.role === "STORE" && current !== "store" && current !== "myinfo") window.location.replace(STORE_HOME);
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
  const allowed = !need || me.permissions.includes(need);
  return (
    <MeContext value={me}>
      <TodoContext value={todo}>
        <header className="abar">
          <b>梦想15分钟 관리</b>
          <StaffNav me={me} current={current} todo={todo.todo} />
          <span className="sp" style={{ flex: 1 }} />
          <span className="who">{me.name ?? me.email} · {ROLE_KO[me.role]}</span>
          <Link className="mini" href={PASSWORD_PAGE} aria-current={current === "password" ? "page" : undefined}>비밀번호 변경</Link>
          <button className="mini" onClick={logout}>로그아웃</button>
        </header>
        <main className="amain" id="main">
          {allowed ? children : <div className="empty" role="alert">이 계정은 이 화면을 쓸 수 없습니다. <Link href={me.role === "STORE" ? STORE_HOME : SUPPLIER_ROLES.includes(me.role) ? contentHome(me.role) : "/admin"}>처음 화면으로</Link></div>}
        </main>
      </TodoContext>
    </MeContext>
  );
}

/** red count = real work waiting (할 일); never used for "current page" */
function Badge({ n }: { n: number }) {
  if (n <= 0) return null;
  return (
    <span className="nbadge">
      <span className="sr-only"> 할 일 </span>
      {n > 99 ? "99+" : n}
      <span className="sr-only">건</span>
    </span>
  );
}

function NavLink({ item, current, badge = 0 }: { item: NavItem; current: ShellPage; badge?: number }) {
  return (
    <Link href={item.href} aria-current={isCurrent(item, current) ? "page" : undefined} title={item.title}>
      {item.label}
      <Badge n={badge} />
    </Link>
  );
}

/**
 * Staff menu (src/components/admin/nav.ts). Small menus: one flat row. ADMIN: two levels — group buttons (disclosure
 * pattern: aria-expanded / aria-controls; ←/→/Home/End move between groups) and the open group's links. The group of
 * the current page is open on load and marked "현재" (neutral underline); the current link has aria-current="page".
 * ADMIN: red counts (오늘 할 일, GET /api/admin/todo) on groups and links; 통계 is hidden while its feature flag is off.
 * Clicking another group goes to that group's first page (2026-12-12 owner report: the previous page's content stayed
 * under a newly opened group, e.g. 매물 관리 under 상담).
 */
function StaffNav({ me, current, todo }: { me: Me; current: ShellPage; todo: OpsTodo | null }) {
  const model = navModel(me, current, todo);
  const badges = navBadges(todo);
  const [open, setOpen] = useState<NavGroupKey | null>(null);
  const router = useRouter();
  // pages stay mounted but hidden (cacheComponents → Activity): forget the group picked on this page when it is hidden,
  // so coming back shows the page's own group, not the one that was clicked before leaving
  useLayoutEffect(() => () => setOpen(null), []);
  const btns = useRef<(HTMLButtonElement | null)[]>([]);
  if (model.mode === "flat")
    return (
      <nav className="anav" aria-label="관리 메뉴">
        {model.items.map((i) => <NavLink key={i.key} item={i} current={current} badge={badges[i.href]} />)}
      </nav>
    );
  const openKey = open ?? model.openKey;
  const g = model.groups.find((x) => x.key === openKey) ?? model.groups[0]!;
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    const n = model.groups.length;
    const to = e.key === "ArrowRight" ? (idx + 1) % n : e.key === "ArrowLeft" ? (idx - 1 + n) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    btns.current[to]?.focus();
  };
  return (
    <nav className="anav2" aria-label="관리 메뉴">
      <ul className="ngroups" role="list">
        {model.groups.map((x, idx) => (
          <li key={x.key}>
            <button
              type="button"
              ref={(el) => {
                btns.current[idx] = el;
              }}
              className={x.current ? "cur" : undefined}
              aria-expanded={x.key === g.key}
              aria-controls="anav-items"
              title={x.hint}
              onClick={() => {
                setOpen(x.key);
                if (!x.current && x.items[0]) router.push(x.items[0].href);
              }}
              onKeyDown={(e) => onKey(e, idx)}
            >
              {x.label}
              {x.current && <span className="sr-only"> (현재 위치)</span>}
              <Badge n={x.badge} />
            </button>
          </li>
        ))}
      </ul>
      <ul className="nitems" id="anav-items" role="list" aria-label={`${g.label} 메뉴`}>
        {g.items.map((i) => (
          <li key={i.key}><NavLink item={i} current={current} badge={badges[i.href]} /></li>
        ))}
      </ul>
    </nav>
  );
}
