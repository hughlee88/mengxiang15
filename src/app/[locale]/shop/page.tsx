import { notFound } from "next/navigation";
import { isLocale } from "@/i18n";
import { ComingSoon } from "@/components/customer/ComingSoon";

/** shop tab — W3. Friendly "coming soon" for now. */
export default async function ShopPage({ params }: PageProps<"/[locale]/shop">) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return <ComingSoon locale={locale} tab="shop" />;
}
