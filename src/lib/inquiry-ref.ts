/**
 * Short reference number of an inquiry shown to the customer after submitting (owner decision 2026-12-13) and on the staff
 * inquiry screens, so a customer who writes to the official WeChat can be matched: "Q-" + the last 6 characters of the id,
 * upper-cased. Derived (not stored) — staff match it against the same derivation.
 */
export function inquiryRef(id: string): string {
  return `Q-${id.slice(-6).toUpperCase()}`;
}

/** "Q-AB12CD" / "q-ab12cd" / "QAB12CD" → the id suffix to match ("ab12cd"); null when it is not a reference number */
export function parseInquiryRef(text: string): string | null {
  const m = /^Q-?([A-Za-z0-9]{6})$/i.exec(text.trim());
  return m ? m[1]!.toLowerCase() : null;
}

/** chosenStoreId sent when the customer picks "记不清 / 기억 안 남" (owner 2026-12-13) → the most recently scanned store */
export const STORE_CHOICE_RECENT = "RECENT";
