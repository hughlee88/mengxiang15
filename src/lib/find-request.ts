/**
 * 帮我找 / 구해 주세요 (inquiry kind FIND_REQUEST) — 2026-12-09 owner decision. The customer asks the platform to find a
 * product (luxury / living / beauty section). Shared by the form (client) and submitInquiry (server); pure, no
 * server-only imports. The server stays authoritative.
 *
 * Rules
 *  - contact: at least one of WeChat ID or phone (both inputs shown, "至少填写一项")
 *  - of the item fields below, at least FIND_MIN_FILLED must be filled; the photos count as one field together
 *  - quantity is an integer ≥ 1 and only counts when the customer typed it (the input starts empty)
 *  - reference link: http(s) only via normalizeExternalLink; a pasted share text ("【淘宝】… https://m.tb.cn/x …")
 *    is reduced to its first web address first
 */
import { normalizeExternalLink } from "./external-link";
import { FIND_REQUEST_CATEGORIES } from "./content-fields";

export { FIND_REQUEST_CATEGORIES };
export type FindCategory = (typeof FIND_REQUEST_CATEGORIES)[number];

/** 收货方式 / 받는 방법: 济州当面交付 · 送到住处 · 都可以 */
export const FIND_PICKUP = ["meet", "deliver", "either"] as const;
export type FindPickup = (typeof FIND_PICKUP)[number];
export const FIND_PICKUP_KO: Record<FindPickup, string> = { meet: "제주에서 직접 전달", deliver: "숙소로 배송", either: "상관없음" };

export const FIND_MIN_FILLED = 2;
export const FIND_LIMITS = { brand: 60, title: 80, code: 60, neededBy: 40, notes: 500, qtyMax: 999, priceMax: 1_000_000_000 } as const;

/** the item part of a FIND_REQUEST (contact is separate: wechatId / phone of the inquiry) */
export interface FindFields {
  brand?: string | null;
  title?: string | null;
  qty?: number | null;
  code?: string | null;
  maxPrice?: number | null;
  neededBy?: string | null;
  pickup?: string | null;
  link?: string | null;
  notes?: string | null;
}

/** keys counted for the "≥ 2 fields" rule, plus "photos" */
export const FIND_COUNTED = ["brand", "title", "qty", "code", "photos", "maxPrice", "neededBy", "pickup", "link", "notes"] as const;

const has = (v: string | null | undefined) => typeof v === "string" && v.trim().length > 0;

/** how many item fields are filled (photos = one field when ≥ 1 photo) */
export function findFilledCount(f: FindFields, photoCount: number): number {
  let n = 0;
  if (has(f.brand)) n++;
  if (has(f.title)) n++;
  if (f.qty != null) n++;
  if (has(f.code)) n++;
  if (photoCount > 0) n++;
  if (f.maxPrice != null) n++;
  if (has(f.neededBy)) n++;
  if (f.pickup && (FIND_PICKUP as readonly string[]).includes(f.pickup)) n++;
  if (has(f.link)) n++;
  if (has(f.notes)) n++;
  return n;
}

/** at least one contact (WeChat ID or phone) */
export function hasFindContact(wechatId: string | null | undefined, phone: string | null | undefined): boolean {
  return has(wechatId) || has(phone);
}

/** a phone number the staff can call: 6–20 digits (with + - space ( ) allowed around them) */
export function isContactPhone(phone: string): boolean {
  const p = phone.trim();
  if (!/^[0-9+\-\s()]+$/.test(p)) return false;
  const digits = p.replace(/\D/g, "").length;
  return digits >= 6 && digits <= 20;
}

/** pasted share text → its first http(s) address; a plain address is returned as typed */
export function extractLink(input: string | null | undefined): string {
  const s = (input ?? "").trim();
  if (!s || !/\s/.test(s)) return s;
  const m = s.match(/https?:\/\/[^\s<>"'，。、；！？）】」』]+/i);
  return m ? m[0] : s;
}

/** reference link → normalized href / null; ok:false when it is not a usable web address */
export function normalizeFindLink(input: string | null | undefined): { ok: true; value: string | null } | { ok: false } {
  const r = normalizeExternalLink(extractLink(input));
  return r.ok ? r : { ok: false };
}
