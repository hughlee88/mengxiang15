/**
 * Pure inquiry rules (no DB): attribution decision (HANDOFF 4장 2번), stay / people checks (HANDOFF 3.3), status
 * transitions (HANDOFF 2.6). Numbers come from settings / listing terms — never literals here.
 */
import type { Role } from "../rbac/permissions";

export type AttributionMethodValue = "AUTO_SINGLE" | "CUSTOMER_CHOICE" | "ADMIN_OVERRIDE" | "NONE";

export type AttributionDecision =
  | { ok: true; method: AttributionMethodValue; storeId: string | null }
  | { ok: false; code: "STORE_CHOICE_REQUIRED" | "STORE_CHOICE_INVALID" };

/**
 * candidates: ACTIVE stores scanned by the visitor/customer, most recent first.
 *  0 → NONE (a chosen store is rejected — nothing to choose from)
 *  1 → AUTO_SINGLE (a chosen store must be that one)
 *  ≥2 → the customer must choose one of them (no default) → CUSTOMER_CHOICE
 */
export function decideAttribution(candidates: readonly string[], chosen: string | null | undefined): AttributionDecision {
  const pick = chosen ?? null;
  if (candidates.length === 0) return pick ? { ok: false, code: "STORE_CHOICE_INVALID" } : { ok: true, method: "NONE", storeId: null };
  if (candidates.length === 1) {
    if (pick && pick !== candidates[0]) return { ok: false, code: "STORE_CHOICE_INVALID" };
    return { ok: true, method: "AUTO_SINGLE", storeId: candidates[0]! };
  }
  if (!pick) return { ok: false, code: "STORE_CHOICE_REQUIRED" };
  if (!candidates.includes(pick)) return { ok: false, code: "STORE_CHOICE_INVALID" };
  return { ok: true, method: "CUSTOMER_CHOICE", storeId: pick };
}

/** stay length in days: explicit days, or months × daysPerMonth (setting inquiry.stay.daysPerMonth) */
export function stayDaysOf(input: { stayDays?: number | null; stayMonths?: number | null }, daysPerMonth: number): number | null {
  if (input.stayDays != null) return input.stayDays;
  if (input.stayMonths != null) return input.stayMonths * daysPerMonth;
  return null;
}

export type StayCheck = { ok: true } | { ok: false; code: "STAY_TOO_SHORT"; minMonths: number; minDays: number };

/** HANDOFF 3.3: 체류일수 < 최소 개월 × daysPerMonth → 제출 불가 */
export function checkStay(stayDays: number | null, minMonths: number | null | undefined, daysPerMonth: number): StayCheck {
  if (!minMonths || minMonths <= 0 || stayDays === null) return { ok: true };
  const minDays = minMonths * daysPerMonth;
  return stayDays < minDays ? { ok: false, code: "STAY_TOO_SHORT", minMonths, minDays } : { ok: true };
}

export type PeopleCheck = { ok: true; overPeople: boolean } | { ok: false; code: "PEOPLE_OVER_LIMIT"; maxPeople: number };

/**
 * HANDOFF 3.3: people > 권장 최대 인원 → the UI shows a popup; the inquiry is accepted and flagged overPeople unless the
 * landlord does not allow extra people (extraOk = false) → rejected. extraOk unknown (null) → accepted + flagged.
 */
export function checkPeople(people: number | null | undefined, maxPeople: number | null | undefined, extraOk: boolean | null | undefined): PeopleCheck {
  if (people == null || maxPeople == null || maxPeople <= 0 || people <= maxPeople) return { ok: true, overPeople: false };
  if (extraOk === false) return { ok: false, code: "PEOPLE_OVER_LIMIT", maxPeople };
  return { ok: true, overPeople: true };
}

export type InquiryStatusValue = "NEW" | "CONTACTED" | "CONTRACTED" | "CLOSED";
export const INQUIRY_STATUSES: readonly InquiryStatusValue[] = ["NEW", "CONTACTED", "CONTRACTED", "CLOSED"];

/**
 * Manual status changes (신규 → 연락 → 계약 → 종료). CONTRACTED is normally set by the contract confirmation
 * (contracts/submissions.ts) or, for agency travel inquiries, by recording the booking (travel/bookings.ts); manually
 * only by ADMIN. AGENCY (own travel inquiries, 2026-12-09): 상담 중 (CONTACTED), 성사 안 됨 (CLOSED), reopen. Ownership (BROKER own office, INTERPRETER assigned) is checked
 * by the caller.
 */
export const STATUS_TRANSITIONS: Record<string, readonly Role[]> = {
  "NEW>CONTACTED": ["ADMIN", "BROKER", "INTERPRETER", "AGENCY"],
  "NEW>CONTRACTED": ["ADMIN"],
  "CONTACTED>CONTRACTED": ["ADMIN"],
  "NEW>CLOSED": ["ADMIN", "BROKER", "AGENCY"],
  "CONTACTED>CLOSED": ["ADMIN", "BROKER", "AGENCY"],
  "CONTRACTED>CLOSED": ["ADMIN", "BROKER", "AGENCY"],
  /** undo a manual CONTRACTED (refused when a contract was confirmed or a travel booking exists) */
  "CONTRACTED>CONTACTED": ["ADMIN"],
  /** reopen (refused when a contract was confirmed / a travel booking exists → CLOSED>CONTRACTED instead) */
  "CLOSED>CONTACTED": ["ADMIN", "AGENCY"],
  "CLOSED>CONTRACTED": ["ADMIN"],
};

export type TransitionCheck = { ok: true } | { ok: false; code: "INVALID_TRANSITION" | "TRANSITION_FORBIDDEN" };

export function checkTransition(role: Role, from: InquiryStatusValue, to: InquiryStatusValue): TransitionCheck {
  const roles = STATUS_TRANSITIONS[`${from}>${to}`];
  if (!roles) return { ok: false, code: "INVALID_TRANSITION" };
  return roles.includes(role) ? { ok: true } : { ok: false, code: "TRANSITION_FORBIDDEN" };
}

/** what the actor may do next (UI hint) */
export function allowedTransitions(role: Role, from: InquiryStatusValue): InquiryStatusValue[] {
  return INQUIRY_STATUSES.filter((to) => STATUS_TRANSITIONS[`${from}>${to}`]?.includes(role));
}

/** staff list: "wx_abc123" → "wx****23" */
export function maskWechat(v: string): string {
  if (v.length <= 3) return v.slice(0, 1) + "**";
  return v.slice(0, 2) + "*".repeat(Math.min(v.length - 4, 6) || 1) + v.slice(-2);
}
