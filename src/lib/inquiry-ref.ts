/**
 * Short reference number of an inquiry shown to the customer after submitting (owner decision 2026-12-13) and on the staff
 * inquiry screens, so a customer who writes to the official WeChat can be matched: "Q-" + the last 6 characters of the id,
 * upper-cased. Derived (not stored) — staff match it against the same derivation.
 */
export function inquiryRef(id: string): string {
  return `Q-${id.slice(-6).toUpperCase()}`;
}

/** chosenStoreId sent when the customer picks "记不清 / 기억 안 남" (owner 2026-12-13) → the most recently scanned store */
export const STORE_CHOICE_RECENT = "RECENT";
