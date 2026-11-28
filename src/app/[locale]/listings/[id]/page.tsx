import { Suspense } from "react";
import { notFound } from "next/navigation";
import { isLocale } from "@/i18n";
import { ListingDetail, DetailSkeleton } from "@/components/customer/ListingDetail";

async function Detail({ params }: { params: PageProps<"/[locale]/listings/[id]">["params"] }) {
  const { locale, id } = await params;
  if (!isLocale(locale)) notFound();
  return <ListingDetail locale={locale} id={id} />;
}

/** Listing detail. The id and the DB read are request-time, streamed inside Suspense behind a skeleton. */
export default function ListingPage({ params }: PageProps<"/[locale]/listings/[id]">) {
  return (
    <Suspense fallback={<DetailSkeleton />}>
      <Detail params={params} />
    </Suspense>
  );
}
