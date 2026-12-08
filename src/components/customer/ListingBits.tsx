import type { ReactNode } from "react";
import type { Locale, T } from "@/i18n";
import { legalLabel, listingFacts, type FactKey } from "./format";
import { IconArea, IconBath, IconBed, IconCar, IconFloor, IconVerified } from "./icons";

const FACT_ICON: Record<FactKey, () => ReactNode> = { rooms: IconBed, baths: IconBath, areaM2: IconArea, floor: IconFloor, parking: IconCar };

/**
 * One-line key facts (rooms · baths · ㎡ · floor · parking) — only values that exist. Each item: stroke icon (hidden
 * from screen readers) + visible short value; the full field name is read out instead of the icon.
 */
export function FactsRow({ facts, locale, tr, className }: {
  facts: Partial<Record<FactKey, string | number | null>>;
  locale: Locale;
  tr: T;
  className?: string;
}) {
  const items = listingFacts(facts);
  if (!items.length) return null;
  return (
    <ul className={className ? `facts ${className}` : "facts"} aria-label={tr("facts.label")}>
      {items.map(({ key, value }) => {
        const Icon = FACT_ICON[key];
        const shown = key === "rooms" ? tr("facts.rooms", { n: value }) : key === "baths" ? tr("facts.baths", { n: value }) : value;
        return (
          <li key={key}>
            <Icon />
            <span className="sr-only">{legalLabel(locale, key, tr)}: </span>
            <span>{shown}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** 已登记中介 check badge next to the office name (only when the office is active with a real registration number). */
export function OfficeBadge({ tr }: { tr: T }) {
  return (
    <span className="vbadge" title={tr("office.verifiedHint")}>
      <IconVerified />
      {tr("office.verified")}
    </span>
  );
}

/** "参考图片" overlay on a reference photo / video (Media.isReference, set by the operator). */
export function RefTag({ label }: { label: string }) {
  return <span className="reftag">{label}</span>;
}
