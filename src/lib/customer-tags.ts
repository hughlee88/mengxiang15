/**
 * Keyword tags that mean nothing to customers (internal / sample markers). Hidden from the customer feed and
 * detail chips (applied once, in the public serializer). Compared case-insensitively, ignoring surrounding
 * brackets and spaces, so "[샘플]", "【样例】" and "Sample" are all hidden. Add new words here only.
 */
export const HIDDEN_CUSTOMER_TAGS: readonly string[] = ["샘플", "样例", "样品", "sample", "예시", "示例", "example", "테스트", "测试", "test", "demo", "데모"];

const norm = (s: string) => s.replace(/[\s[\]【】()（）#＃]/g, "").toLowerCase();
const HIDDEN = new Set(HIDDEN_CUSTOMER_TAGS.map(norm));

export function isHiddenCustomerTag(tag: string): boolean {
  const n = norm(tag);
  return !n || HIDDEN.has(n);
}

/** Customer-visible tags: denylisted / empty ones dropped, duplicates removed, order kept. */
export function customerTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tags) {
    const v = t.trim();
    if (isHiddenCustomerTag(v) || seen.has(norm(v))) continue;
    seen.add(norm(v));
    out.push(v);
  }
  return out;
}
