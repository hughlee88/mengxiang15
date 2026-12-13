import { getDb } from "@/server/db";
import { getSetting } from "@/server/settings";
import { translator, type Locale } from "@/i18n";
import { cnyRefAmount } from "./format";

/**
 * "约 ¥9,474（参考汇率）" under a won price on customer detail pages (owner decision 2026-12-13). The rate is the operator's
 * monthly: the amount is a monthly rent ("月租约 ¥…"). Setting display.krwPerCny (won per 1 yuan); 0, a missing setting or no price → nothing is shown. Server component.
 */
export async function CnyRef({ won, locale, monthly = false }: { won: number | bigint | null | undefined; locale: Locale; monthly?: boolean }) {
  if (!won) return null;
  let rate = 0;
  try {
    rate = await getSetting(getDb(), "display.krwPerCny");
  } catch {
    return null;
  }
  const amount = cnyRefAmount(won, rate);
  if (!amount) return null;
  return (
    <span className="fine cnyref" style={{ display: "block", fontSize: 13, fontWeight: 400 }}>
      {translator(locale)(monthly ? "price.cnyRefMonthly" : "price.cnyRef", { amount })}
    </span>
  );
}
