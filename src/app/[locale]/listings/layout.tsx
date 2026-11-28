import { notFound } from "next/navigation";
import { isLocale } from "@/i18n";
import { DetailHeader } from "@/components/customer/ListingDetail";

/** Detail chrome (back + title). Only depends on the locale, so it is part of the static shell. */
export default async function ListingsLayout({ children, params }: LayoutProps<"/[locale]/listings">) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  return (
    <>
      <DetailHeader locale={locale} />
      {children}
    </>
  );
}
