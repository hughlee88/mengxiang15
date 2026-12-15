/** listing editor: unsaved input kept on the device (src/components/admin/listing-draft.ts) — broker report 2026-12-15 */
import { beforeEach, describe, expect, it } from "vitest";
import { DRAFT_MAX_AGE_MS, clearDraft, restoreDraft, saveDraft, type DraftState } from "@/components/admin/listing-draft";

const mem = new Map<string, string>();
(globalThis as { window?: unknown }).window = {
  localStorage: {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  },
};

const base = (): DraftState => ({
  vals: { area: "nohyeong", linkUrl: "", location: "", legal: { addr: "", areaM2: "", rent: "" }, terms: { minMonths: "" }, est: {} },
  prop: { mode: "none" },
  ko: { title: "", desc: "", tags: "" },
});

describe("listing draft", () => {
  beforeEach(() => mem.clear());

  it("typed fields come back after leaving the page (nothing saved on the server meanwhile)", () => {
    const b = base();
    const cur = base();
    cur.vals.legal.addr = "제주시 노형동 123-4";
    cur.vals.legal.rent = "850000";
    cur.ko.title = "노형동 원룸";
    saveDraft("L1", b, cur);
    const r = restoreDraft("L1", base());
    expect(r.restored).toBe(3);
    expect(r.state.vals.legal.addr).toBe("제주시 노형동 123-4");
    expect(r.state.vals.legal.rent).toBe("850000");
    expect(r.state.ko.title).toBe("노형동 원룸");
    expect(r.state.vals.legal.areaM2).toBe("");
  });

  it("a field saved differently in the meantime is not overwritten; the other fields still come back", () => {
    const cur = base();
    cur.vals.legal.addr = "내 입력 주소";
    cur.vals.legal.areaM2 = "33";
    saveDraft("L2", base(), cur);
    const now = base();
    now.vals.legal.addr = "다른 사람이 저장한 주소";
    const r = restoreDraft("L2", now);
    expect(r.state.vals.legal.addr).toBe("다른 사람이 저장한 주소");
    expect(r.state.vals.legal.areaM2).toBe("33");
    expect(r.restored).toBe(1);
  });

  it("nothing to restore after a save (cleared) or after 7 days", () => {
    const cur = base();
    cur.vals.legal.addr = "x";
    saveDraft("L3", base(), cur);
    clearDraft("L3");
    expect(restoreDraft("L3", base()).restored).toBe(0);
    saveDraft("L4", base(), cur, Date.now() - DRAFT_MAX_AGE_MS - 1000);
    expect(restoreDraft("L4", base()).restored).toBe(0);
    expect(mem.has("m15.draft.listing.L4")).toBe(false);
  });

  it("a broken stored value is ignored", () => {
    mem.set("m15.draft.listing.L5", "{not json");
    expect(restoreDraft("L5", base()).restored).toBe(0);
  });
});
