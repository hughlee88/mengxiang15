/**
 * Optional external link (homepage / landing page / promo page made by the business itself) on partners, shop items,
 * tours, travel products, agencies and listings. One shared rule for staff input (server validation), the staff forms
 * and customer rendering. Pure — no server-only imports (used by client components too).
 *
 *  - trimmed; "" / null / undefined → null (no link)
 *  - absolute http:// or https:// URL only (javascript:, data:, mailto:, protocol-relative … are refused)
 *  - no whitespace / control / invisible characters, no credentials (user:pass@), host must be a dotted name or IP
 *  - at most EXTERNAL_LINK_MAX characters, before and after normalization
 *  - the stored value is the parser's normalized href (lower-case scheme and host, punycode host)
 *
 * Customers only ever get a plain <a target="_blank" rel="noopener noreferrer nofollow ugc"> — the URL is never
 * fetched, embedded or previewed by the platform.
 */

export const EXTERNAL_LINK_MAX = 500;

export type ExternalLinkResult = { ok: true; value: string | null } | { ok: false; error: string };

// C0 / C1 controls, all Unicode whitespace, zero-width and bidi-control characters, BOM
const BAD_CHARS = /[\s\u0000-\u001f\u007f-\u009f\u00ad\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/u;

export const EXTERNAL_LINK_ERRORS = {
  type: "외부 링크는 문자열(웹 주소)이어야 합니다.",
  tooLong: `외부 링크는 ${EXTERNAL_LINK_MAX}자 이하로 입력하세요.`,
  chars: "외부 링크에 공백이나 보이지 않는 문자가 들어 있습니다. 주소만 붙여 넣으세요.",
  scheme: "외부 링크는 https:// 또는 http:// 로 시작하는 웹 주소만 입력할 수 있습니다.",
  invalid: "외부 링크가 올바른 웹 주소가 아닙니다. 예: https://example.com",
  credentials: "아이디·비밀번호가 들어간 주소(user:pass@)는 쓸 수 없습니다.",
} as const;

/** Validate + normalize. Never throws. */
export function normalizeExternalLink(input: unknown): ExternalLinkResult {
  if (input === null || input === undefined) return { ok: true, value: null };
  if (typeof input !== "string") return { ok: false, error: EXTERNAL_LINK_ERRORS.type };
  const s = input.trim();
  if (!s) return { ok: true, value: null };
  if (s.length > EXTERNAL_LINK_MAX) return { ok: false, error: EXTERNAL_LINK_ERRORS.tooLong };
  if (BAD_CHARS.test(s)) return { ok: false, error: EXTERNAL_LINK_ERRORS.chars };
  // explicit scheme + "//" check first: the URL parser would accept "http:example.com" or "HTTP:/x" leniently
  if (!/^https?:\/\/[^/\\]/i.test(s)) return { ok: false, error: EXTERNAL_LINK_ERRORS.scheme };
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, error: EXTERNAL_LINK_ERRORS.invalid };
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, error: EXTERNAL_LINK_ERRORS.scheme };
  if (u.username || u.password || /^https?:\/\/[^/?#]*@/i.test(s)) return { ok: false, error: EXTERNAL_LINK_ERRORS.credentials };
  const host = u.hostname;
  // a public web address: dotted host name (labels non-empty, TLD not numeric-only unless it is an IPv4) or [IPv6]
  const ipv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
  const ipv6 = host.startsWith("[") && host.endsWith("]");
  const labels = host.split(".");
  const dotted = labels.length >= 2 && labels.every((l) => l.length > 0 && l.length <= 63) && /[a-z]/i.test(labels[labels.length - 1]!);
  if (!host || !(ipv4 || ipv6 || dotted)) return { ok: false, error: EXTERNAL_LINK_ERRORS.invalid };
  const href = u.href;
  if (href.length > EXTERNAL_LINK_MAX) return { ok: false, error: EXTERNAL_LINK_ERRORS.tooLong };
  return { ok: true, value: href };
}

/** Normalized href for display, or null when the stored value is empty / no longer valid (never render those). */
export function safeExternalHref(v: unknown): string | null {
  const r = normalizeExternalLink(v);
  return r.ok ? r.value : null;
}

/** Host shown next to the button ("www." dropped): "https://www.example.com/a" → "example.com". Punycode is kept. */
export function externalLinkHost(href: string): string {
  try {
    return new URL(href).hostname.replace(/^www\./i, "");
  } catch {
    return "";
  }
}
