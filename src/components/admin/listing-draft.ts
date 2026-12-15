/**
 * Listing editor draft (unsaved input kept on this device) — broker report 2026-12-15: typed the address, went to
 * 자료 올리기, came back → empty. Thin wrapper over form-draft.ts (per-field restore, 7 days, cleared on save).
 */
import { FORM_DRAFT_MAX_AGE_MS, clearFormDraft, restoreFormDraft, saveFormDraft } from "./form-draft";

export const DRAFT_MAX_AGE_MS = FORM_DRAFT_MAX_AGE_MS;
type Flat = Record<string, string>;
export interface DraftState {
  vals: { area: string; linkUrl: string; location: string; legal: Flat; terms: Flat; est: Flat };
  prop: unknown;
  ko: { title: string; desc: string; tags: string };
}
const key = (id: string) => `listing.${id}`;

export const saveDraft = (id: string, base: DraftState, cur: DraftState, now = Date.now()) => saveFormDraft(key(id), base, cur, now);
export const clearDraft = (id: string) => clearFormDraft(key(id));
export const restoreDraft = (id: string, base: DraftState, now = Date.now()) => restoreFormDraft(key(id), base, now);
