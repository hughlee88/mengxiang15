/**
 * Unsaved listing-editor input kept on this device (localStorage) so it survives what used to lose it (broker report
 * 2026-12-15: typed the address, went to 자료 올리기, came back → empty):
 *  - leaving the editor for another screen (upload page, menu) and coming back,
 *  - the phone reloading the page (low memory while picking photos, tab restored later),
 *  - the editor body remounting after another panel changes the listing (key=updatedAt: media, translation, raw, import).
 * Restoring is per field: a field comes back only while the server value it was typed over is unchanged, so a newer
 * save by someone else is never overwritten. Cleared on a successful save; ignored after DRAFT_MAX_AGE_MS.
 */
export const DRAFT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const PREFIX = "m15.listing-draft.";

type Flat = Record<string, string>;
export interface DraftState {
  vals: { area: string; linkUrl: string; location: string; legal: Flat; terms: Flat; est: Flat };
  prop: unknown;
  ko: { title: string; desc: string; tags: string };
}
interface Stored {
  v: 1;
  at: number;
  base: DraftState;
  cur: DraftState;
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function saveDraft(id: string, base: DraftState, cur: DraftState, now = Date.now()) {
  const st = storage();
  if (!st) return;
  try {
    st.setItem(PREFIX + id, JSON.stringify({ v: 1, at: now, base, cur } satisfies Stored));
  } catch {
    /* storage full / blocked — the in-app leave guard still protects the input */
  }
}

export function clearDraft(id: string) {
  try {
    storage()?.removeItem(PREFIX + id);
  } catch {
    /* ignore */
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Merge a stored draft onto the current server values. Returns the merged state and how many fields came back
 * (0 → nothing to restore; the stored draft is dropped).
 */
export function restoreDraft(id: string, base: DraftState, now = Date.now()): { state: DraftState; restored: number } {
  const st = storage();
  const out: DraftState = { vals: { ...base.vals, legal: { ...base.vals.legal }, terms: { ...base.vals.terms }, est: { ...base.vals.est } }, prop: base.prop, ko: { ...base.ko } };
  let restored = 0;
  let s: Stored | null = null;
  try {
    const raw = st?.getItem(PREFIX + id);
    s = raw ? (JSON.parse(raw) as Stored) : null;
  } catch {
    s = null;
  }
  if (!s || s.v !== 1 || typeof s.at !== "number" || now - s.at > DRAFT_MAX_AGE_MS || !s.base || !s.cur) {
    if (s) clearDraft(id);
    return { state: out, restored: 0 };
  }
  for (const k of ["area", "linkUrl", "location"] as const) {
    if (s.cur.vals?.[k] !== undefined && s.cur.vals[k] !== s.base.vals?.[k] && s.base.vals?.[k] === base.vals[k]) {
      out.vals[k] = s.cur.vals[k];
      restored++;
    }
  }
  for (const g of ["legal", "terms", "est"] as const) {
    const cur = s.cur.vals?.[g] ?? {};
    const was = s.base.vals?.[g] ?? {};
    for (const k of Object.keys(cur)) {
      // only fields this form still shows (est items depend on the listing type)
      if (!(k in base.vals[g])) continue;
      if (cur[k] !== was[k] && was[k] === base.vals[g][k]) {
        out.vals[g][k] = cur[k]!;
        restored++;
      }
    }
  }
  if (!same(s.cur.prop, s.base.prop) && same(s.base.prop, base.prop)) {
    out.prop = s.cur.prop;
    restored++;
  }
  for (const k of ["title", "desc", "tags"] as const) {
    if (s.cur.ko?.[k] !== undefined && s.cur.ko[k] !== s.base.ko?.[k] && s.base.ko?.[k] === base.ko[k]) {
      out.ko[k] = s.cur.ko[k];
      restored++;
    }
  }
  if (!restored) clearDraft(id);
  return { state: out, restored };
}
