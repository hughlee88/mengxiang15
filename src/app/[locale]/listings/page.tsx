import { redirect } from "next/navigation";

/** /[locale]/listings has no list of its own: rentals are the home page */
export default async function ListingsIndex({ params }: PageProps<"/[locale]/listings">) {
  const { locale } = await params;
  redirect(`/${locale}`);
}
