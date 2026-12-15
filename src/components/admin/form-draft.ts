/**
 * Unsaved editor input kept on this device (localStorage) so it survives leaving the screen, a page reload (phones
 * reload pages while picking photos) and editor remounts (key=updatedAt). Used by the listing editor and the content
 * editor (쇼핑 상품 · 투어 · 여행 상품 · 제휴 상점) — broker report 2026-12-15.
 *
 * Restoring is per field (every string / number / boolean leaf of the form state): a field comes back only while the
 * server value it was typed over is unchanged, so a newer save by someone else is never overwritten. Cleared on a
 * successful save; ignored after FORM_DRAFT_MAX_AGE_MS.
 */
export const FORM_DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const PREFIX = "m15.draft.";

type Leaf = string | number | boolean | null;
interface Stored {
  v: 1;
  at: number;
  base: unknown;
  cur: unknown;
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** { a: { b: "x" } } → { "a.b": "x" } (arrays by index) */
function flatten(v: unknown, path = "", out: Record<string, Leaf> = {}): Record<string, Leaf> {
  if (v === null || typeof v !== "object") {
    if (path) out[path] = (v ?? null) as Leaf;
    return out;
  }
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) flatten(x, path ? `${path}.${k}` : k, out);
  return out;
}

function setPath(obj: unknown, path: string, value: Leaf) {
  const keys = path.split(".");
  let o = obj as Record<string, unknown>;
  for (const k of keys.slice(0, -1)) {
    if (o[k] === null || typeof o[k] !== "object") return;
    o = o[k] as Record<string, unknown>;
  }
  o[keys[keys.length - 1]!] = value;
}

export function saveFormDraft(key: string, base: unknown, cur: unknown, now = Date.now()) {
  try {
    storage()?.setItem(PREFIX + key, JSON.stringify({ v: 1, at: now, base, cur } satisfies Stored));
  } catch {
    /* storage full / blocked — the leave guard still protects the input */
  }
}

export function clearFormDraft(key: string) {
  try {
    storage()?.removeItem(PREFIX + key);
  } catch {
    /* ignore */
  }
}

/** Merge a stored draft onto the current server state. restored = number of fields that came back (0 → dropped). */
export function restoreFormDraft<T>(key: string, base: T, now = Date.now()): { state: T; restored: number } {
  const state = JSON.parse(JSON.stringify(base)) as T;
  let s: Stored | null = null;
  try {
    const raw = storage()?.getItem(PREFIX + key);
    s = raw ? (JSON.parse(raw) as Stored) : null;
  } catch {
    s = null;
  }
  if (!s || s.v !== 1 || typeof s.at !== "number" || now - s.at > FORM_DRAFT_MAX_AGE_MS) {
    if (s) clearFormDraft(key);
    return { state, restored: 0 };
  }
  const was = flatten(s.base);
  const cur = flatten(s.cur);
  const nowBase = flatten(base);
  let restored = 0;
  for (const [p, v] of Object.entries(cur)) {
    // only fields this form still has, typed over a value that is still the server value (editors keep every field
    // in their state, empty ones as "" — see koOf in ContentEditor)
    if (!(p in nowBase) || !(p in was)) continue;
    if (v !== was[p] && was[p] === nowBase[p]) {
      setPath(state, p, v);
      restored++;
    }
  }
  if (!restored) clearFormDraft(key);
  return { state, restored };
}
