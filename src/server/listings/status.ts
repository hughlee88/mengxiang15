/**
 * Listing status machine: draft → pending → approved → hidden
 *
 *  submit   draft            → pending   BROKER(own) / ADMIN
 *  withdraw pending|approved|hidden → draft  BROKER(own) / ADMIN   (broker takes it back to edit / off the market)
 *  approve  pending          → approved  ADMIN — BLOCKED while missingLegal() is non-empty
 *  reject   pending          → draft     ADMIN — reason required (stored in rejectReason)
 *  hide     approved         → hidden    ADMIN
 *  unhide   hidden           → approved  ADMIN — legal re-checked
 *
 * Edits: a BROKER change to legal/terms/est on a pending/approved/hidden listing sends it to `pending`
 * (the published content must be re-approved). Shared fields (area, Korean intro, media) do not change status.
 */
import type { MissingItem } from "@/lib/legal";
import type { ListingStatus } from "@/lib/listing-fields";
import { ApiError } from "../errors";
import { REAPPROVAL_GROUPS, type ListingFieldGroup } from "../rbac/fields";
import { can, type Action, type Role } from "../rbac/permissions";

export type TransitionAction = "submit" | "withdraw" | "approve" | "reject" | "hide" | "unhide";

interface Rule {
  from: readonly ListingStatus[];
  to: ListingStatus;
  permission: Action;
  requiresLegal?: boolean;
  requiresReason?: boolean;
}

export const TRANSITIONS: Record<TransitionAction, Rule> = {
  submit: { from: ["draft"], to: "pending", permission: "listing:submit" },
  withdraw: { from: ["pending", "approved", "hidden"], to: "draft", permission: "listing:withdraw" },
  approve: { from: ["pending"], to: "approved", permission: "listing:approve", requiresLegal: true },
  reject: { from: ["pending"], to: "draft", permission: "listing:reject", requiresReason: true },
  hide: { from: ["approved"], to: "hidden", permission: "listing:hide" },
  unhide: { from: ["hidden"], to: "approved", permission: "listing:unhide", requiresLegal: true },
};

/** Pure check. Throws ApiError; returns the target status. Ownership is checked separately. */
export function planTransition(
  role: Role,
  action: TransitionAction,
  from: ListingStatus,
  ctx: { missing: MissingItem[]; reason?: string | null },
): ListingStatus {
  const rule = TRANSITIONS[action];
  if (!rule) throw new ApiError(400, "UNKNOWN_ACTION", "알 수 없는 동작입니다.");
  if (!can(role, rule.permission)) throw new ApiError(403, "FORBIDDEN", "권한이 없습니다.");
  if (!rule.from.includes(from))
    throw new ApiError(409, "INVALID_TRANSITION", `현재 상태(${from})에서는 이 동작(${action})을 할 수 없습니다.`, { from, action });
  if (rule.requiresReason && !ctx.reason?.trim()) throw new ApiError(400, "REASON_REQUIRED", "반려 사유를 입력하세요.");
  if (rule.requiresLegal && ctx.missing.length)
    throw new ApiError(422, "LEGAL_INCOMPLETE", "공개 불가 · 미입력 항목: " + ctx.missing.map((m) => m.label).join(", "), { missing: ctx.missing });
  return rule.to;
}

/** Status after an edit. */
export function statusAfterEdit(role: Role, status: ListingStatus, changedGroups: readonly ListingFieldGroup[]): ListingStatus {
  if (role !== "BROKER" || status === "draft" || status === "pending") return status;
  return changedGroups.some((g) => REAPPROVAL_GROUPS.includes(g)) ? "pending" : status;
}
