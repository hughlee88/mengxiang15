import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isLocale, pick, t } from "@/i18n";
import { Footer, Header } from "@/components/customer/Header";
import { InquiryForm } from "@/components/customer/InquiryForm";
import { INQUIRY_KEYS } from "@/components/customer/inquiry-keys";

export async function generateMetadata({ params }: PageProps<"/[locale]/ask">): Promise<Metadata> {
  const { locale } = await params;
  return isLocale(locale) ? { title: t(locale, "ask.title") } : {};
}

/** 咨询 tab: general question (kind ASK, message required) — same form, consent and store choice as the listing form. */
export default async function AskPage({ params }: PageProps<"/[locale]/ask">) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return (
    <>
      <Header locale={locale} active="ask" />
      <main id="main" className="sec" style={{ borderBottom: 0 }}>
        <h1 style={{ fontSize: 20, margin: "4px 0 8px" }}>{t(locale, "ask.title")}</h1>
        <p className="fine" style={{ marginTop: 0 }}>{t(locale, "ask.intro")}</p>
        <InquiryForm kind="ASK" locale={locale} s={pick(locale, INQUIRY_KEYS)} />
      </main>
      <Footer locale={locale} />
    </>
  );
}
