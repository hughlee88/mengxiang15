import { pick, type Locale } from "@/i18n";
import { A2HS_KEYS } from "./a2hs-keys";
import { AddToHomeButton } from "./AddToHomeButton";

/** Server wrapper for the 添加到桌面 button (customer main screen): passes only the strings it needs. */
export function AddToHome({ locale }: { locale: Locale }) {
  return <AddToHomeButton locale={locale} s={pick(locale, A2HS_KEYS)} />;
}

