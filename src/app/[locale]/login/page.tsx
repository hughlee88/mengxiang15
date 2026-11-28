import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isLocale, pick, t } from "@/i18n";
import { Footer, Header } from "@/components/customer/Header";
import { CustomerAuth } from "@/components/customer/CustomerAuth";
import { AUTH_KEYS } from "@/components/customer/auth-keys";

export async function generateMetadata({ params }: PageProps<"/[locale]/login">): Promise<Metadata> {
  const { locale } = await params;
  return isLocale(locale) ? { title: t(locale, "auth.title") } : {};
}

/** Customer login / register (wechatId + PIN). Optional — guests can still send interest. */
export default async function LoginPage({ params }: PageProps<"/[locale]/login">) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return (
    <>
      <Header locale={locale} active={null} />
      <main id="main" className="sec" style={{ borderBottom: 0 }}>
        <h1 style={{ fontSize: 20, margin: "4px 0 8px" }}>{t(locale, "auth.title")}</h1>
        <CustomerAuth locale={locale} s={pick(locale, AUTH_KEYS)} />
      </main>
      <Footer locale={locale} />
    </>
  );
}
