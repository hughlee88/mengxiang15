import { formatWon } from "@/lib/money";
import type { DealType, RentArea, PropertyType } from "@/lib/listing-fields";
import type { T } from "@/i18n";

/** demo priceLine(): [main, sub] */
export function priceLine(
  l: { sec: "rent" | "estate"; dealType: DealType | null; deposit: number | null; rent: number | null; sale: number | null },
  tr: T,
): [string, string] {
  if (l.dealType === "SALE") return [l.sale ? formatWon(l.sale) : tr("price.saleNegotiable"), ""];
  if (l.sec === "rent" || l.dealType === "MONTHLY" || l.dealType === "LEASE") {
    return [
      l.rent ? tr("price.perMonth", { amount: formatWon(l.rent) }) : tr("price.rentNegotiable"),
      l.deposit !== null && l.deposit !== undefined ? tr("price.deposit", { amount: formatWon(l.deposit) }) : "",
    ];
  }
  return [l.deposit ? formatWon(l.deposit) : tr("price.negotiable"), ""];
}

export function subLabel(l: { sec: "rent" | "estate"; area: RentArea | null; ptype: PropertyType | null }, tr: T): string {
  if (l.sec === "rent") return l.area ? tr(`area.${l.area}`) : "";
  return l.ptype ? tr(`ptype.${l.ptype}`) : "";
}
