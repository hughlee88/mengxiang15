/** content editor draft (쇼핑 상품 등): nested fields (ko.extra.defect) come back per field — form-draft.ts */
import { beforeEach, describe, expect, it } from "vitest";
import { restoreFormDraft, saveFormDraft } from "@/components/admin/form-draft";

const mem = new Map<string, string>();
(globalThis as { window?: unknown }).window = {
  localStorage: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) },
};
const base = () => ({ vals: { price: "30000", cond: "NEW" }, ko: { title: "가방", desc: "", tags: "", extra: { defect: "" } } });

describe("form draft (content editor)", () => {
  beforeEach(() => mem.clear());
  it("restores nested fields; a field changed on the server meanwhile keeps the server value", () => {
    const cur = base();
    cur.vals.price = "28000";
    cur.ko.desc = "정품";
    cur.ko.extra.defect = "모서리 긁힘";
    saveFormDraft("content.shop-items.X", base(), cur);
    const now = base();
    now.vals.price = "25000"; // saved by the operator meanwhile
    const r = restoreFormDraft("content.shop-items.X", now);
    expect(r.state.vals.price).toBe("25000");
    expect(r.state.ko.desc).toBe("정품");
    expect(r.state.ko.extra.defect).toBe("모서리 긁힘");
    expect(r.restored).toBe(2);
  });
  it("fields the form no longer has are ignored", () => {
    const cur = { ...base(), vals: { ...base().vals, gone: "x" } };
    saveFormDraft("k", { ...base(), vals: { ...base().vals, gone: "" } }, cur);
    expect(restoreFormDraft("k", base()).restored).toBe(0);
  });
});
