/**
 * Content status machine (shop items / tours / travel products / partner pages): draft → pending → approved → hidden.
 * `approved` is the published state (same word as listings). Pure — ownership is checked by the caller.
 *
 *  submit   draft                     → pending   owner / ADMIN — requirements checked, except operator-only ones
 *  withdraw pending|approved|hidden   → draft     owner / ADMIN
 *  approve  draft|pending             → approved  ADMIN only (ADMIN's own content is published directly) — requirements checked
 *  reject   pending                   → draft     ADMIN, reason required
 *  hide     approved                  → hidden    ADMIN
 *  unhide   hidden                    → approved  ADMIN — requirements re-checked
 *
 * A supplier's edit of approved / hidden content sends it back to `pending` (HANDOFF 2.5: 운영자 승인 후 공개).
 */
import type { ContentStatus, ContentType } from "@/lib/content-fields";
import { ApiError } from "../errors";
import { can, type Role } from "../rbac/permissions";

export type ContentAction = "submit" | "withdraw" | "approve" | "reject" | "hide" | "unhide";

interface Rule {
  from: readonly ContentStatus[];
  to: ContentStatus;
  /** true → content:approve (ADMIN); false → owner or ADMIN */
  adminOnly: boolean;
  requiresChecks?: boolean;
  /** submit: every requirement except operator-only ones (e.g. 명품 정품 감정 확인 — only ADMIN can tick it) */
  requiresSupplierChecks?: boolean;
  requiresReason?: boolean;
}

export const CONTENT_TRANSITIONS: Record<ContentAction, Rule> = {
  submit: { from: ["draft"], to: "pending", adminOnly: false, requiresSupplierChecks: true },
  withdraw: { from: ["pending", "approved", "hidden"], to: "draft", adminOnly: false },
  approve: { from: ["draft", "pending"], to: "approved", adminOnly: true, requiresChecks: true },
  reject: { from: ["pending"], to: "draft", adminOnly: true, requiresReason: true },
  hide: { from: ["approved"], to: "hidden", adminOnly: true },
  unhide: { from: ["hidden"], to: "approved", adminOnly: true, requiresChecks: true },
};

export interface MissingReq {
  key: string;
  label: string;
  /** only the operator can fill it (ADMIN-only field): does not block the supplier's 승인 요청 */
  operatorOnly?: boolean;
}

/** requirements the supplier must fill before 승인 요청 (operator-only ones are left to the operator) */
export const supplierMissing = (missing: readonly MissingReq[]) => missing.filter((m) => !m.operatorOnly);

export function planContentTransition(role: Role, action: ContentAction, from: string, ctx: { missing: MissingReq[]; reason?: string | null }): ContentStatus {
  const rule = CONTENT_TRANSITIONS[action];
  if (!rule) throw new ApiError(400, "UNKNOWN_ACTION", "알 수 없는 동작입니다.");
  if (rule.adminOnly && !can(role, "content:approve")) throw new ApiError(403, "FORBIDDEN", "승인·반려·숨김은 운영자만 할 수 있습니다.");
  if (!rule.from.includes(from as ContentStatus))
    throw new ApiError(409, "INVALID_TRANSITION", `현재 상태(${from})에서는 이 동작(${action})을 할 수 없습니다.`, { from, action });
  if (rule.requiresReason && !ctx.reason?.trim()) throw new ApiError(400, "REASON_REQUIRED", "반려 사유를 입력하세요.");
  if (rule.requiresSupplierChecks) {
    const miss = supplierMissing(ctx.missing);
    if (miss.length) throw new ApiError(422, "SUBMIT_INCOMPLETE", "승인 요청 전에 채워야 할 항목: " + miss.map((m) => m.label).join(", "), { missing: miss });
  }
  if (rule.requiresChecks && ctx.missing.length)
    throw new ApiError(422, "CONTENT_INCOMPLETE", "공개 불가 · 미입력 항목: " + ctx.missing.map((m) => m.label).join(", "), { missing: ctx.missing });
  return rule.to;
}

/** Status after an edit: suppliers' edits of published / hidden content need re-approval; ADMIN edits keep the status. */
export function contentStatusAfterEdit(role: Role, status: string): string {
  if (can(role, "content:approve")) return status;
  return status === "approved" || status === "hidden" ? "pending" : status;
}

export interface ApprovalInput {
  type: ContentType;
  ko: { title: string; extra: Record<string, string> } | null;
  photoCount: number;
  mediaCount: number;
  price?: bigint | null;
  cat?: string | null;
  cond?: string | null;
  authCertified?: boolean;
  agencyId?: string | null;
}

const isBlank = (s: string | null | undefined) => !s || !s.trim();

/** What blocks publishing (approve / unhide). Translations are NOT required here: customers only see published text. */
export function missingForApproval(x: ApprovalInput): MissingReq[] {
  const miss: MissingReq[] = [];
  if (isBlank(x.ko?.title)) miss.push({ key: "ko.title", label: x.type === "PARTNER" ? "상점 이름(한국어)" : "제목(한국어)" });
  switch (x.type) {
    case "SHOP_ITEM":
      if (x.price == null || x.price <= BigInt(0)) miss.push({ key: "price", label: "가격" });
      if (x.photoCount < 1) miss.push({ key: "media.photo", label: "상품 사진" });
      if (x.cond === "USED" && isBlank(x.ko?.extra.defect)) miss.push({ key: "ko.extra.defect", label: "하자 설명(중고 필수)" });
      // demo: 名品 — 正品鉴定证书 is issued by the platform before the item can be sold
      if (x.cat === "luxury" && !x.authCertified) miss.push({ key: "authCertified", label: "명품 정품 감정 확인", operatorOnly: true });
      break;
    case "TOUR":
      if (x.photoCount < 1) miss.push({ key: "media.photo", label: "관광지 사진" });
      break;
    case "TRAVEL_PRODUCT":
      if (x.price == null || x.price <= BigInt(0)) miss.push({ key: "price", label: "가격" });
      if (!x.agencyId) miss.push({ key: "agencyId", label: "여행사" });
      break;
    case "PARTNER":
      if (x.mediaCount < 1) miss.push({ key: "media", label: "소개 영상 또는 사진" });
      if (isBlank(x.ko?.extra.benefit)) miss.push({ key: "ko.extra.benefit", label: "플랫폼 고객 혜택" });
      break;
  }
  return miss;
}
