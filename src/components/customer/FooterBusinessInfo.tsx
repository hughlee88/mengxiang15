import { connection } from "next/server";
import { pick, type Locale } from "@/i18n";
import { FOOTER_BIZ_KEYS } from "@/lib/business-info-view";
import { getDb } from "@/server/db";
import { getPublicBusinessInfo } from "@/server/business-info";
import { BusinessInfoFooter } from "@/components/shared/BusinessInfoFooter";

/**
 * Footer 사업자 정보 from the `business.info` setting, read at request time (`connection()`, so it must be inside a
 * <Suspense> boundary). Not configured / unreadable → renders nothing.
 */
export async function FooterBusinessInfo({ locale }: { locale: Locale }) {
  await connection();
  const info = await getPublicBusinessInfo(getDb(), locale);
  return <BusinessInfoFooter info={info} labels={pick(locale, FOOTER_BIZ_KEYS)} />;
}
