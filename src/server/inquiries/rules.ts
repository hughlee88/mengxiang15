/**
 * Pure inquiry rules (no DB): attribution decision (HANDOFF 4장 2번), stay / people checks (HANDOFF 3.3), status
 * transitions (HANDOFF 2.6). Numbers come from settings / listing terms — never literals here.
 */
import type { Role } from "../rbac/permissions";

export type AttributionMethodValue = "AUTO_SINGLE" | "CUSTOMER_CHOICE" | "CUSTOMER_UNSURE" | "ADMIN_OVERRIDE" | "NONE";

import { STORE_CHOICE_RECENT } from "@/lib/inquiry-ref";
export { STORE_CHOICE_RECENT };

export type AttributionDecision =
  | { ok: true; method: AttributionMethodValue; storeId: string | null }
  | { ok: false; code: "STORE_CHOICE_REQUIRED" | "STORE_CHOICE_INVALID" };

/**
 * candidates: ACTIVE stores scanned by the visitor/customer, most recent first.
 *  0 → NONE (a chosen store is rejected — nothing to choose from)
 *  1 → AUTO_SINGLE (a chosen store must be that one)
 *  ≥2 → the customer must choose one of them (no default) → CUSTOMER_CHOICE, or "记不清" (STORE_CHOICE_RECENT) → the most
 *       recently scanned store → CUSTOMER_UNSURE
 * STORE_CHOICE_RECENT with 0 / 1 candidates behaves like no choice (NONE / AUTO_SINGLE).
 */
export function decideAttribution(candidates: readonly string[], chosen: string | null | undefined): AttributionDecision {
  const recent = chosen === STORE_CHOICE_RECENT;
  const pick = recent ? null : (chosen ?? null);
  if (candidates.length === 0) return pick ? { ok: false, code: "STORE_CHOICE_INVALID" } : { ok: true, method: "NONE", storeId: null };
  if (candidates.length === 1) {
    if (pick && pick !== candidates[0]) return { ok: false, code: "STORE_CHOICE_INVALID" };
    return { ok: true, method: "AUTO_SINGLE", storeId: candidates[0]! };
  }
  if (recent) return { ok: true, method: "CUSTOMER_UNSURE", storeId: candidates[0]! };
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
 * Owner decision 2026-12-10: only the platform side (ADMIN / assigned INTERPRETER — 梦想15分钟 official WeChat) makes the
 * first contact with a real-estate customer, so a BROKER can neither mark the first contact (NEW → CONTACTED) nor close
 * an inquiry nobody has contacted yet (NEW → CLOSED would silence the 15-minute reminder).
 */
export const STATUS_TRANSITIONS: Record<string, readonly Role[]> = {
  "NEW>CONTACTED": ["ADMIN", "INTERPRETER", "AGENCY"],
  "NEW>CONTRACTED": ["ADMIN"],
  "CONTACTED>CONTRACTED": ["ADMIN"],
  "NEW>CLOSED": ["ADMIN", "AGENCY"],
  "CONTACTED>CLOSED": ["ADMIN", "BROKER", "AGENCY"],
  "CONTRACTED>CLOSED": ["ADMIN", "BROKER", "AGENCY"],
  /** undo a manual CONTRACTED (refused when a contract was confirmed or a travel booking exists) */
  "CONTRACTED>CONTACTED": ["ADMIN"],
  /** reopen (refused when a contract was confirmed / a travel booking exists → CLOSED>CONTRACTED instead) */
  "CLOSED>CONTACTED": ["ADMIN", "AGENCY"],
  "CLOSED>CONTRACTED": ["ADMIN"],
};

/**
 * Roles that may record the first contact with the customer ("연락함", firstResponseAt): the platform side (ADMIN, the
 * assigned INTERPRETER) and, for its own travel inquiries, the AGENCY (it contacts the customer directly, 2026-12-09).
 * Never BROKER (owner decision 2026-12-10).
 */
export const FIRST_CONTACT_ROLES: readonly Role[] = ["ADMIN", "INTERPRETER", "AGENCY"];

export function canRecordFirstContact(role: Role): boolean {
  return FIRST_CONTACT_ROLES.includes(role);
}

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

/** "010-1234-5678" → "***-****-5678": every digit but the last 4 hidden (separators kept) */
export function maskPhone(v: string): string {
  const total = (v.match(/\d/g) ?? []).length;
  let seen = 0;
  return v.replace(/\d/g, (d) => (++seen > total - 4 ? d : "*"));
}

/**
 * Owner decision 2026-12-13: a BROKER always sees the customer's WeChat ID (and phone) masked — the platform makes the
 * first contact and relays; brokers never contact the customer directly. ADMIN / INTERPRETER / AGENCY see them in full.
 */
export function contactMaskedFor(role: Role): boolean {
  return role === "BROKER";
}

/**
 * A BROKER may not close (종료) an inquiry while its contract submission waits for the operator's confirmation
 * (SUBMITTED): closing would bury the contract the operator still has to check. Only the operator can reopen a closed
 * inquiry anyway.
 */
export function brokerCloseBlocked(role: Role, to: InquiryStatusValue, contractStatus: string | null | undefined): boolean {
  return role === "BROKER" && to === "CLOSED" && contractStatus === "SUBMITTED";
}

/** allowedTransitions minus a broker's 종료 while the contract awaits confirmation (UI hint; the server re-checks) */
export function allowedTransitionsFor(role: Role, from: InquiryStatusValue, contractStatus: string | null | undefined): InquiryStatusValue[] {
  return allowedTransitions(role, from).filter((to) => !brokerCloseBlocked(role, to, contractStatus));
}
