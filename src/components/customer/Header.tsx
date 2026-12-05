import Link from "next/link";
import { Suspense } from "react";
import { translator, type Locale } from "@/i18n";
import { LogoMark } from "./Logo";
import { IconUser } from "./icons";
import { LangSwitcher } from "./LangSwitcher";
import { FooterBusinessInfo } from "./FooterBusinessInfo";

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
 * Sticky header: logo, language switcher, account, 6 tabs (demo .top/.bar/.tabs). Server component.
 * The person icon opens /me (마이페이지); /me sends guests — and everyone while the `mypage` flag is off — to login.
 */
export function Header({ locale, active }: { locale: Locale; active: TabKey | null }) {
  const tr = translator(locale);
  return (
    <header className="top">
      <div className="bar">
        <Link className="logo" href={`/${locale}`} aria-label={tr("nav.home")}>
          <LogoMark />
          <span>{tr("app.name")}</span>
        </Link>
        <span className="sp" />
        <LangSwitcher locale={locale} label={tr("lang.label")} names={{ "zh-CN": tr("lang.zh-CN"), ko: tr("lang.ko"), en: tr("lang.en") }} />
        <Link className="ib" href={`/${locale}/me`} prefetch={false} aria-label={tr("nav.account")}>
          <IconUser />
        </Link>
      </div>
      <nav className="tabs" aria-label={tr("nav.tabs")}>
        {TABS.map((tb) => (
          <Link key={tb.key} href={`/${locale}${tb.path}`} prefetch={false} aria-current={active === tb.key ? "page" : undefined}>
            {tr(`tab.${tb.key}`)}
          </Link>
        ))}
      </nav>
    </header>
  );
}

/** Customer footer; the 사업자 정보 block (전자상거래법 표시 사항) appears only when ADMIN has entered it (settings business.info). */
export function Footer({ locale }: { locale: Locale }) {
  const tr = translator(locale);
  return (
    <footer className="foot">
      <span>{tr("footer.beta")}</span>
      <span>{tr("footer.contract")}</span>
      <Suspense fallback={null}>
        <FooterBusinessInfo locale={locale} />
      </Suspense>
      <Link href="/admin/login" lang="ko" prefetch={false}>{tr("footer.staff")}</Link>
    </footer>
  );
}
