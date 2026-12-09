import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isLocale, pick, t } from "@/i18n";
import { Footer, Header } from "@/components/customer/Header";
import { InquiryForm } from "@/components/customer/InquiryForm";
import { INQUIRY_KEYS } from "@/components/customer/inquiry-keys";

export async function generateMetadata({ params }: PageProps<"/[locale]/partnership">): Promise<Metadata> {
  const { locale } = await params;
  return isLocale(locale) ? { title: t(locale, "partner.title") } : {};
}

/**
 * 合作咨询 / 제휴 문의 (footer link, 2026-12-09): individuals or businesses ask about working with the platform. Guests
 * allowed; same form, consent, rate limits and CSRF as the other public inquiries (kind PARTNERSHIP, ADMIN-only).
 */
export default async function PartnershipPage({ params }: PageProps<"/[locale]/partnership">) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return (
    <>
      <Header locale={locale} active={null} />
      <main id="main" className="sec" style={{ borderBottom: 0 }}>
        <h1 style={{ fontSize: 20, margin: "4px 0 8px" }}>{t(locale, "partner.title")}</h1>
        <p className="fine" style={{ marginTop: 0 }}>{t(locale, "partner.intro")}</p>
        <InquiryForm kind="PARTNERSHIP" locale={locale} s={pick(locale, INQUIRY_KEYS)} backHref={`/${locale}`} />
      </main>
      <Footer locale={locale} />
    </>
  );
}
