/**
 * Plural choice without the dictionaries (safe for client bundles): a key may have a "<key>_one" variant (present in
 * all three dictionaries; zh-CN / ko repeat the plural text). It is used when the count var ({n}, else {months}) is 1.
 */
type Vars = Record<string, string | number>;

function countOf(vars?: Vars): number | null {
  const v = vars?.n ?? vars?.months;
  return v === undefined || v === "" ? null : Number(v);
}

/** "<key>_one" when the count is 1 and that variant exists in `strings`, else `key` */
export function pluralKey<K extends string>(strings: Partial<Record<string, string>>, key: K, vars?: Vars): K {
  return countOf(vars) === 1 && strings[`${key}_one`] !== undefined ? (`${key}_one` as K) : key;
}

/**
 * For picked string subsets in client components: fillCount(s, "me.people", { n: 1 }) → "1 person" (en).
 * The "<key>_one" variant must be among the picked keys (list it next to the plural key).
 */
export function fillCount(strings: Partial<Record<string, string>>, key: string, vars: Vars): string {
  const tpl = strings[pluralKey(strings, key, vars)] ?? strings[key] ?? key;
  return tpl.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}
