import { pick, type Locale } from "@/i18n";
import { FavoriteButton, type FavoriteType } from "./FavoriteButton";
import { FAVORITE_KEYS } from "./MyPageKeys";
import { featureEnabled } from "./MyPageFlag";

/**
 * Server slot for the ♡ button on detail pages: rendered only while the `mypage` feature flag is on (favorites are a
 * mypage feature). Use inside request-time rendering (after connection()).
 */
export async function FavoriteSlot({ type, id, locale }: { type: FavoriteType; id: string; locale: Locale }) {
  if (!(await featureEnabled("mypage"))) return null;
  return <FavoriteButton type={type} id={id} locale={locale} s={pick(locale, FAVORITE_KEYS)} />;
}
