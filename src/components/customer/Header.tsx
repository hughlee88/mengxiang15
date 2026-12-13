import Link from "next/link";
import { Suspense } from "react";
import { translator, type Locale } from "@/i18n";
import { LogoMark } from "./Logo";
import { IconUser } from "./icons";
import { LangMenu } from "./LangMenu";
import { FooterBusinessInfo } from "./FooterBusinessInfo";

/** The 6 customer sections (HANDOFF 1: 租房 / 房产 / 购物 / 景点 / 商家 / 咨询). */
export const TABS = [
  { key: "rent", path: "" },
  { key: "estate", path: "/estate" },
  { key: "shop", path: "/shop" },
  { key: "tour", path: "/tour" },
  { key: "ad", path: "/ad" },
  { key: "ask", path: "/ask" },
] as const;
export type TabKey = (typeof TABS)[number]["key"];

/**
 * Bottom tab bar: max 5 items (Instagram pattern). 景点 and 商家 share the 发现 (Explore) item — both are "what is
 * around me" content, and a 2-way 景点 | 商家 switch sits under the top bar on those two pages (EXPLORE).
 */
const BOTTOM = [
  { key: "rent", path: "", label: "tab.rent", tabs: ["rent"] },
  { key: "estate", path: "/estate", label: "nav.bn.estate", tabs: ["estate"] },
  { key: "shop", path: "/shop", label: "tab.shop", tabs: ["shop"] },
  { key: "explore", path: "/tour", label: "nav.explore", tabs: ["tour", "ad"] },
  { key: "ask", path: "/ask", label: "tab.ask", tabs: ["ask"] },
] as const;
const EXPLORE = ["tour", "ad"] as const;

/**
 * Slim sticky top bar (logo · language · account · 济州生活) + fixed bottom tab bar. Server component.
 * The person icon opens /me (마이페이지); /me sends guests — and everyone while the `mypage` flag is off — to login.
 * Rendered as a fragment: the bottom bar is a sibling of <header> so its position:fixed never depends on the
 * sticky header, and `.bnav ~ .foot` reserves room for it at the end of the page.
 */
export function Header({ locale, active }: { locale: Locale; active: TabKey | "life" | null }) {
  const tr = translator(locale);
  const explore = active === "tour" || active === "ad";
  return (
    <>
      <header className="top">
        <div className="bar">
          <Link className="logo" href={`/${locale}`} aria-label={tr("nav.home")}>
            <LogoMark />
            <span>{tr("app.name")}</span>
          </Link>
          <LangMenu locale={locale} />
          <Link className="ib" href={`/${locale}/me`} prefetch={false} aria-label={tr("nav.account")}>
            <IconUser />
          </Link>
          {/* owner decision 2026-12-13: 济州生活 (제주 생활 소식) at the right end of the top bar */}
          <Link className="lifebtn" href={`/${locale}/life`} prefetch={false} aria-current={active === "life" ? "page" : undefined}>
            <span>{tr("nav.life")}</span>
          </Link>
        </div>
        {explore && (
          <nav className="subtabs" aria-label={tr("nav.explore")}>
            {EXPLORE.map((k) => (
              <Link key={k} href={`/${locale}/${k}`} prefetch={false} aria-current={active === k ? "page" : undefined}>
                {tr(`tab.${k}`)}
              </Link>
            ))}
          </nav>
        )}
      </header>
      <nav className="bnav" aria-label={tr("nav.tabs")}>
        {BOTTOM.map(({ key, path, label, tabs }) => {
          const on = active !== null && (tabs as readonly string[]).includes(active);
          // "page" only when the link is this exact page (发现 on /ad links to /tour → "true" = current section)
          const cur = on ? (active === tabs[0] ? "page" : "true") : undefined;
          return (
            // each menu name sits inside its own coloured ring (.bn-c, colour per data-k); the current one is filled
            <Link key={key} href={`/${locale}${path}`} prefetch={false} aria-current={cur} data-k={key}>
              <span className="bn-c">{tr(label)}</span>
            </Link>
          );
        })}
      </nav>
    </>
  );
}

/** Customer footer; the 사업자 정보 block (전자상거래법 표시 사항) appears only when ADMIN has entered it (settings business.info). */
export function Footer({ locale }: { locale: Locale }) {
  const tr = translator(locale);
  return (
    <footer className="foot">
      <p>{tr("footer.beta")}</p>
      <p>{tr("footer.contract")}</p>
      <Suspense fallback={null}>
        <FooterBusinessInfo locale={locale} />
      </Suspense>
      <div className="foot-links">
        <Link href={`/${locale}/partnership`} prefetch={false}>{tr("footer.partner")}</Link>
        <Link href="/admin/login" lang="ko" prefetch={false}>{tr("footer.staff")}</Link>
      </div>
    </footer>
  );
}
