import { notFound } from "next/navigation";
import { isLocale } from "@/i18n";
import { ComingSoon } from "@/components/customer/ComingSoon";

/** ask tab — W3. Friendly "coming soon" for now. */
export default async function AskPage({ params }: PageProps<"/[locale]/ask">) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <ComingSoon locale={locale} tab="ask" />;
}
