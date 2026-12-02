import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { isLocale, pick, t, type Locale } from "@/i18n";
import { Footer, Header } from "@/components/customer/Header";
import { MyPage } from "@/components/customer/MyPage";
import { MYPAGE_KEYS } from "@/components/customer/MyPageKeys";
import { featureEnabled } from "@/components/customer/MyPageFlag";

export async function generateMetadata({ params }: PageProps<"/[locale]/me">): Promise<Metadata> {
  const { locale } = await params;
  return isLocale(locale) ? { title: t(locale, "me.title") } : {};
}

async function Gate({ locale }: { locale: Locale }) {
  await connection();
  // feature flag `mypage` off → the person icon keeps working as the login entry
  if (!(await featureEnabled("mypage"))) redirect(`/${locale}/login`);
  return <MyPage locale={locale} s={pick(locale, MYPAGE_KEYS)} />;
}

/** 마이페이지 /[locale]/me — 我的收藏 · 我的咨询 (再次提交) · 我的订单. Logged-in customers (the client checks the session). */
export default async function MePage({ params }: PageProps<"/[locale]/me">) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return (
    <>
      <Header locale={locale} active={null} />
      <main id="main">
        <Suspense fallback={<div className="empty" role="status" aria-busy="true">{t(locale, "me.loading")}</div>}>
          <Gate locale={locale} />
        </Suspense>
      </main>
      <Footer locale={locale} />
    </>
  );
}
