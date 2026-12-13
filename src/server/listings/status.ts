/**
 * Listing status machine: draft → pending → approved → hidden
 *
 *  submit   draft            → pending   BROKER(own) / ADMIN — BLOCKED while a required 임대 조건 is missing
 *                                         (rent: 임대인 최소 요구 기간, missingLegal key "terms.minMonths")
 *  withdraw pending|approved|hidden → draft  BROKER(own) / ADMIN   (broker takes it back to edit / off the market)
 *  approve  pending          → approved  ADMIN — BLOCKED while missingLegal() is non-empty
 *  reject   pending          → draft     ADMIN — reason required (stored in rejectReason)
 *  hide     approved         → hidden    ADMIN
 *  unhide   hidden           → approved  ADMIN — legal re-checked
 *  close_contract approved   → contracted 계약 완료(비공개): BROKER(own) / ADMIN (owner decision 2026-12-13). Off every customer
 *                                         screen; approval (approvedAt) and translations are kept. Idempotent in the
 *                                         service (already contracted → no-op). Never set automatically by contract confirm.
 *  relist   contracted       → approved  다시 공개: BROKER(own) / ADMIN — no re-approval; legal / import review re-checked and
 *                                         the active rent limit (listing.rent.maxCount) applies again
 *  (withdraw also accepts contracted → draft)
 *
 * Imports (이전 자료 불러오기, src/server/listings/import.ts):
 *  - submit / approve: 409 LEGAL_NOT_CONFIRMED while imported (or ADMIN-edited) legal particulars await the broker's
 *    confirmation (POST …/confirm-legal or a broker save of legal fields)
 *  - approve / unhide: 409 IMPORT_REVIEW_REQUIRED until ADMIN completes the import review
 *
 * Edits: a BROKER change to legal/terms/est or the external link on a pending/approved/hidden listing sends it to `pending`
 * (the published content must be re-approved). Shared fields (area, Korean intro, media) do not change status.
 */
import { isTermsMissingKey, type MissingItem } from "@/lib/legal";
import type { ListingStatus } from "@/lib/listing-fields";
import { ApiError } from "../errors";
import { REAPPROVAL_GROUPS, type ListingFieldGroup } from "../rbac/fields";
import { can, type Action, type Role } from "../rbac/permissions";

export type TransitionAction = "submit" | "withdraw" | "approve" | "reject" | "hide" | "unhide" | "close_contract" | "relist";
export const TRANSITION_ACTIONS = ["submit", "withdraw", "approve", "reject", "hide", "unhide", "close_contract", "relist"] as const satisfies readonly TransitionAction[];

interface Rule {
  from: readonly ListingStatus[];
  to: ListingStatus;
  permission: Action;
  requiresLegal?: boolean;
  /** required 임대 조건 (rent: minimum rental period) must be filled */
  requiresTerms?: boolean;
  requiresReason?: boolean;
  /** broker must have confirmed imported legal particulars */
  requiresLegalConfirmed?: boolean;
  /** ADMIN must have completed the import review */
  requiresImportReview?: boolean;
}

export const TRANSITIONS: Record<TransitionAction, Rule> = {
  submit: { from: ["draft"], to: "pending", permission: "listing:submit", requiresTerms: true, requiresLegalConfirmed: true },
  withdraw: { from: ["pending", "approved", "hidden", "contracted"], to: "draft", permission: "listing:withdraw" },
  approve: { from: ["pending"], to: "approved", permission: "listing:approve", requiresLegal: true, requiresLegalConfirmed: true, requiresImportReview: true },
  reject: { from: ["pending"], to: "draft", permission: "listing:reject", requiresReason: true },
  hide: { from: ["approved"], to: "hidden", permission: "listing:hide" },
  unhide: { from: ["hidden"], to: "approved", permission: "listing:unhide", requiresLegal: true, requiresImportReview: true },
  close_contract: { from: ["approved"], to: "contracted", permission: "listing:close_contract" },
  relist: { from: ["contracted"], to: "approved", permission: "listing:relist", requiresLegal: true, requiresLegalConfirmed: true, requiresImportReview: true },
};

/** Pure check. Throws ApiError; returns the target status. Ownership is checked separately. */
export function planTransition(
  role: Role,
  action: TransitionAction,
  from: ListingStatus,
  ctx: { missing: MissingItem[]; reason?: string | null; legalUnconfirmed?: boolean; importReviewRequired?: boolean },
): ListingStatus {
  const rule = TRANSITIONS[action];
  if (!rule) throw new ApiError(400, "UNKNOWN_ACTION", "알 수 없는 동작입니다.");
  if (!can(role, rule.permission)) throw new ApiError(403, "FORBIDDEN", "권한이 없습니다.");
  if (!rule.from.includes(from))
    throw new ApiError(409, "INVALID_TRANSITION", `현재 상태(${from})에서는 이 동작(${action})을 할 수 없습니다.`, { from, action });
  if (rule.requiresReason && !ctx.reason?.trim()) throw new ApiError(400, "REASON_REQUIRED", "반려 사유를 입력하세요.");
  const termsMissing = ctx.missing.filter((m) => isTermsMissingKey(m.key));
  if (rule.requiresTerms && termsMissing.length)
    throw new ApiError(422, "TERMS_INCOMPLETE", "승인 요청 전에 입력하세요 · 미입력 임대 조건: " + termsMissing.map((m) => m.label).join(", "), { missing: termsMissing });
  if (rule.requiresLegal && ctx.missing.length)
    throw new ApiError(422, "LEGAL_INCOMPLETE", "공개 불가 · 미입력 항목: " + ctx.missing.map((m) => m.label).join(", "), { missing: ctx.missing });
  if (rule.requiresLegalConfirmed && ctx.legalUnconfirmed)
    throw new ApiError(409, "LEGAL_NOT_CONFIRMED", "불러온(또는 운영자가 고친) 법정 표시 항목을 공인중개사가 확인해야 합니다.");
  if (rule.requiresImportReview && ctx.importReviewRequired)
    throw new ApiError(409, "IMPORT_REVIEW_REQUIRED", "불러온 자료를 운영자가 검토 완료해야 공개할 수 있습니다.");
  return rule.to;
}

/** Status after an edit. */
export function statusAfterEdit(role: Role, status: ListingStatus, changedGroups: readonly ListingFieldGroup[]): ListingStatus {
  if (role !== "BROKER" || status === "draft" || status === "pending") return status;
  return changedGroups.some((g) => REAPPROVAL_GROUPS.includes(g)) ? "pending" : status;
}
