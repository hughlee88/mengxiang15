import { notFound } from "next/navigation";
import { isLocale } from "@/i18n";
import { ComingSoon } from "@/components/customer/ComingSoon";

/** tour tab — W3. Friendly "coming soon" for now. */
export default async function TourPage({ params }: PageProps<"/[locale]/tour">) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <ComingSoon locale={locale} tab="tour" />;
}
