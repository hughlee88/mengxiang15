/**
 * Field-level permissions for listings (port of demo fld()/canEdit()/lockTag()):
 *  - 법정 표시 항목 (legal.*), 임대 조건 (terms.*), 부동산 추가 항목 (est.*): 공인중개사 전용 (BROKER only)
 *  - 구분(area), 소개글·태그 (Korean original i18n), 사진 배치(media): 플랫폼·중개사 공동 (ADMIN + BROKER)
 *  - 외부 링크 (linkUrl, optional homepage / landing page): 플랫폼·중개사 공동 (ADMIN + BROKER); a broker change on a
 *    published listing needs re-approval like the price / legal items (customer-visible, not translated)
 *  - 지도 좌표 (location: lat/lng): 플랫폼·중개사 공동 (ADMIN + BROKER), no re-approval (not a legal display item).
 *    The exact point is in the staff view only (ADMIN / BROKER / INTERPRETER, like the legal 소재지); customers get it
 *    snapped to ~500 m (src/server/listings/serialize.ts toPublicListing.approxLocation)
 *  - 중국어 소개 (zh-CN i18n) and review status: 플랫폼 (ADMIN + INTERPRETER)
 */
import type { ApiLang } from "@/lib/lang";
import type { Role } from "./permissions";

export type ListingFieldGroup = "area" | "property" | "link" | "location" | "legal" | "terms" | "est" | "media" | "i18n:original" | "i18n:translation" | "i18n:review";

export const FIELD_GROUP_ROLES: Record<ListingFieldGroup, readonly Role[]> = {
  area: ["ADMIN", "BROKER"],
  /** 호실 (properties) link — internal, no re-approval */
  property: ["ADMIN", "BROKER"],
  /** 외부 링크 (linkUrl) */
  link: ["ADMIN", "BROKER"],
  /** 지도 좌표 (lat/lng) — internal precision, no re-approval */
  location: ["ADMIN", "BROKER"],
  legal: ["BROKER"],
  terms: ["BROKER"],
  est: ["BROKER"],
  media: ["ADMIN", "BROKER"],
  "i18n:original": ["ADMIN", "BROKER"],
  "i18n:translation": ["ADMIN", "INTERPRETER"],
  "i18n:review": ["ADMIN", "INTERPRETER"],
};

/** groups whose change by a broker sends a non-draft listing back to `pending` (re-approval) */
export const REAPPROVAL_GROUPS: readonly ListingFieldGroup[] = ["legal", "terms", "est", "link"];

export function canEditGroup(role: Role, group: ListingFieldGroup): boolean {
  return FIELD_GROUP_ROLES[group].includes(role);
}

/** The original (source) language entered by brokers is Korean. */
export const ORIGINAL_LANG: ApiLang = "ko";

export function i18nGroupFor(lang: ApiLang): ListingFieldGroup {
  return lang === ORIGINAL_LANG ? "i18n:original" : "i18n:translation";
}

/**
 * Given a PATCH body (top-level keys area/legal/terms/est), return the dotted field paths the role may NOT edit.
 * Unknown top-level keys are reported as forbidden too (defence against mass assignment).
 */
/**
 * Groups an ADMIN may additionally edit while the listing's imported data awaits the platform review
 * (listings.importReview = REQUIRED, owner decision 2026-12-04). Audit-logged with before/after.
 */
export const IMPORT_REVIEW_ADMIN_GROUPS: readonly ListingFieldGroup[] = ["legal", "terms", "est"];

export function forbiddenListingFields(role: Role, patch: Record<string, unknown>, ctx: { importReviewRequired?: boolean } = {}): string[] {
  const out: string[] = [];
  const may = (g: ListingFieldGroup) => canEditGroup(role, g) || (role === "ADMIN" && !!ctx.importReviewRequired && IMPORT_REVIEW_ADMIN_GROUPS.includes(g));
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (k === "area") {
      if (!canEditGroup(role, "area")) out.push("area");
    } else if (k === "property" || k === "propertyId") {
      if (!canEditGroup(role, "property")) out.push(k);
    } else if (k === "linkUrl") {
      if (!canEditGroup(role, "link")) out.push(k);
    } else if (k === "location") {
      if (!canEditGroup(role, "location")) out.push(k);
    } else if (k === "legal" || k === "terms" || k === "est") {
      if (!may(k)) {
        const sub = v && typeof v === "object" ? Object.keys(v as object) : [];
        if (sub.length) out.push(...sub.map((s) => `${k}.${s}`));
        else out.push(k);
      }
    } else {
      out.push(k);
    }
  }
  return out;
}

/** Field groups editable by a role — sent to the UI so it can disable inputs (UI hint only). */
export function editableGroups(role: Role): ListingFieldGroup[] {
  return (Object.keys(FIELD_GROUP_ROLES) as ListingFieldGroup[]).filter((g) => canEditGroup(role, g));
}
