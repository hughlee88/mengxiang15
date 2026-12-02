import { describe, expect, it } from "vitest";
import { SIBLING_UNIT_FLAG } from "@/lib/listing-fields";
import { staleFieldTranslations } from "@/lib/translatable";
import { forbiddenListingFields } from "@/server/rbac/fields";
import { planTransition } from "@/server/listings/status";
import { isPublicMedia } from "@/server/media/rules";

// import.ts pulls server modules lazily; the pure helpers do not touch the DB
const { legalKeysToCopy, planMediaCopy, planTranslationCopy, importReviewAfterBrokerEdit } = await import("@/server/listings/import");

const m = (id: string, category: string, kind: "photo" | "video" = "photo", extra: Partial<{ processStatus: string; flag: string | null }> = {}) => ({
  id, category, kind, processStatus: "ready", flag: null, ...extra,
});
const RENT = { sec: "rent" as const, ptype: null };

describe("planMediaCopy", () => {
  const src = [
    m("v1", "main", "video"), m("v2", "extra", "video"), m("e1", "exterior"), m("en1", "entrance"), m("r1", "room"), m("r2", "room"),
    m("d1", "defects"), m("vw", "view"), m("mw", "mapWide"), m("bad", "room", "photo", { processStatus: "uploaded" }), m("fl", "room", "photo", { flag: "needs_trim" }),
  ];
  it("unit scope copies every ready, unflagged row incl. defects", () => {
    const p = planMediaCopy(src, RENT, {}, "unit", false);
    expect(p.copy.map((c) => c.id)).toEqual(["v1", "v2", "e1", "en1", "r1", "r2", "d1", "vw", "mw"].filter((x) => x !== "mw")); // rent has no mapWide
    expect(p.copy.every((c) => c.flag === null)).toBe(true);
    expect(p.skipped.map((s) => [s.id, s.reason])).toEqual([["mw", "CATEGORY_NOT_ALLOWED"], ["bad", "NOT_READY"], ["fl", "FLAGGED"]]);
  });
  it("enforces category max counts against what the target already has", () => {
    const p = planMediaCopy(src, RENT, { main: 1, room: 4 }, "unit", false);
    expect(p.skipped.find((s) => s.id === "v1")?.reason).toBe("CATEGORY_FULL");
    expect(p.copy.map((c) => c.id)).toContain("r1");
    expect(p.skipped.find((s) => s.id === "r2")?.reason).toBe("CATEGORY_FULL");
  });
  it("building scope: building-common categories only by default; defects never", () => {
    const est = { sec: "estate" as const, ptype: "apt" as const };
    const p = planMediaCopy(src, est, {}, "building", false);
    expect(p.copy.map((c) => c.id)).toEqual(["e1", "en1", "mw"]);
    expect(p.skipped.find((s) => s.id === "d1")?.reason).toBe("DEFECTS_OTHER_UNIT");
    expect(p.skipped.find((s) => s.id === "vw")?.reason).toBe("NOT_IN_SCOPE");
    expect(p.skipped.find((s) => s.id === "v1")?.reason).toBe("NOT_IN_SCOPE");
  });
  it("building scope + interiorMedia: interior rows flagged sibling_unit (hidden from customers); defects still never", () => {
    const p = planMediaCopy(src, RENT, {}, "building", true);
    const flagged = p.copy.filter((c) => c.flag === SIBLING_UNIT_FLAG).map((c) => c.id);
    expect(flagged).toEqual(["v1", "v2", "r1", "r2", "vw"]);
    expect(p.copy.find((c) => c.id === "e1")?.flag).toBeNull();
    expect(p.copy.map((c) => c.id)).not.toContain("d1");
    expect(isPublicMedia({ kind: "photo", processStatus: "ready", flag: SIBLING_UNIT_FLAG })).toBe(false);
  });
});

describe("legalKeysToCopy", () => {
  it("unit scope: fixed items, never deal terms", () => {
    const k = legalKeysToCopy("unit", [], null);
    expect(k).toEqual(expect.arrayContaining(["addr", "floor", "direction", "areaM2", "mgmtItems"]));
    for (const v of ["dealType", "deposit", "rent", "sale", "mgmtFee", "moveIn"]) expect(k).not.toContain(v);
  });
  it("building scope: no addr / floor / direction unless requested", () => {
    const k = legalKeysToCopy("building", [], null);
    expect(k).not.toContain("addr");
    expect(k).not.toContain("floor");
    expect(k).not.toContain("direction");
    expect(legalKeysToCopy("building", ["floor"], null)).toContain("floor");
    expect(legalKeysToCopy("building", ["floor", "direction"], null)).toContain("direction");
  });
  it("land targets never receive building-only items", () => {
    expect(legalKeysToCopy("unit", [], "land")).toEqual(["addr", "areaM2", "objType"]);
  });
});

describe("planTranslationCopy", () => {
  const legal = { addr: "제주시 노형동", floor: "6층", mgmtItems: "수도", moveIn: "즉시" };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const text = (l: Record<string, unknown>) => ({ sec: "rent" as const, ptype: null, legal: l as any, est: {} });
  const ko = { title: "제목", desc: "설명", tags: ["a"] };
  const row = {
    lang: "zh_CN" as const, title: "标题", desc: "说明", tags: ["a"], reviewStatus: "published" as const, sourceChangedAt: null,
    fields: { addr: "济州市", floor: "6楼", mgmtItems: "水费", moveIn: "随时" }, fieldSources: null,
  };
  it("identical Korean → published kept; values absent in the target are dropped", () => {
    const p = planTranslationCopy(row, { ko, text: text(legal) }, { ko, text: text({ ...legal, moveIn: null }) });
    expect(p.kept).toBe(true);
    expect(p.data.reviewStatus).toBe("published");
    expect(Object.keys(p.data.fields).sort()).toEqual(["addr", "floor", "mgmtItems"]);
    expect(p.data.fieldSources).toEqual({ addr: "제주시 노형동", floor: "6층", mgmtItems: "수도" });
  });
  it("a different Korean value → that field stale, row not public (published → reviewed)", () => {
    const p = planTranslationCopy(row, { ko, text: text(legal) }, { ko, text: text({ ...legal, floor: "7층" }) });
    expect(p.kept).toBe(false);
    expect(p.staleFields).toEqual(["floor"]);
    expect(p.data.reviewStatus).toBe("reviewed");
    expect(p.markStale).toBe(true);
    expect(staleFieldTranslations(text({ ...legal, floor: "7층" }), p.data.fields, p.data.fieldSources).map((x) => x.key)).toEqual(["floor"]);
  });
  it("different Korean title/desc → draft", () => {
    const p = planTranslationCopy(row, { ko, text: text(legal) }, { ko: { ...ko, desc: "다른 설명" }, text: text(legal) });
    expect(p.textChanged).toBe(true);
    expect(p.data.reviewStatus).toBe("draft");
  });
  it("target office without a published office translation → published row imported as reviewed (F1)", () => {
    const officeMissing = [{ key: "office.name" }, { key: "office.addr" }];
    const p = planTranslationCopy(row, { ko, text: text(legal) }, { ko, text: text(legal) }, officeMissing);
    expect(p.kept).toBe(true); // translation content reused as is
    expect(p.data.reviewStatus).toBe("reviewed");
    expect(p.officeTranslationMissing).toEqual(["office.name", "office.addr"]);
    expect(p.markStale).toBe(false);
    // a reviewed source row is unaffected (nothing to demote, nothing to report)
    const r = planTranslationCopy({ ...row, reviewStatus: "reviewed" }, { ko, text: text(legal) }, { ko, text: text(legal) }, officeMissing);
    expect(r.data.reviewStatus).toBe("reviewed");
    expect(r.officeTranslationMissing).toEqual([]);
    // empty title would also fail the publish gate
    expect(planTranslationCopy({ ...row, title: " " }, { ko, text: text(legal) }, { ko, text: text(legal) }).data.reviewStatus).toBe("reviewed");
  });
  it("a recorded source wins over the source listing's current value", () => {
    const p = planTranslationCopy({ ...row, fieldSources: { floor: "5층" } }, { ko, text: text(legal) }, { ko, text: text(legal) });
    expect(p.staleFields).toEqual(["floor"]);
  });
});

describe("gates & permissions", () => {
  it("submit / approve blocked while legal particulars are unconfirmed; approve / unhide while the import review is open", () => {
    const none: never[] = [];
    const e = (f: () => unknown) => {
      try {
        f();
      } catch (x) {
        return (x as { code: string }).code;
      }
      return null;
    };
    expect(e(() => planTransition("BROKER", "submit", "draft", { missing: none, legalUnconfirmed: true }))).toBe("LEGAL_NOT_CONFIRMED");
    expect(e(() => planTransition("ADMIN", "approve", "pending", { missing: none, legalUnconfirmed: true }))).toBe("LEGAL_NOT_CONFIRMED");
    expect(e(() => planTransition("ADMIN", "approve", "pending", { missing: none, importReviewRequired: true }))).toBe("IMPORT_REVIEW_REQUIRED");
    expect(e(() => planTransition("ADMIN", "unhide", "hidden", { missing: none, importReviewRequired: true }))).toBe("IMPORT_REVIEW_REQUIRED");
    expect(planTransition("BROKER", "submit", "draft", { missing: none, importReviewRequired: true })).toBe("pending");
  });
  it("ADMIN may edit legal / terms / est only while the import review is REQUIRED", () => {
    const patch = { legal: { floor: "7층" }, terms: { minMonths: 2 }, est: { km: 1 } };
    expect(forbiddenListingFields("ADMIN", patch)).toEqual(["legal.floor", "terms.minMonths", "est.km"]);
    expect(forbiddenListingFields("ADMIN", patch, { importReviewRequired: true })).toEqual([]);
    expect(forbiddenListingFields("INTERPRETER", patch, { importReviewRequired: true })).toHaveLength(3);
    expect(forbiddenListingFields("BROKER", { property: { addrBase: "x" }, propertyId: "p" })).toEqual([]);
    expect(forbiddenListingFields("INTERPRETER", { propertyId: "p" })).toEqual(["propertyId"]);
  });
  it("a broker edit of an imported part after the review → REQUIRED again", () => {
    const broker = { id: "b", role: "BROKER" as const, officeId: "o" };
    const l = { importReview: "DONE", importedParts: { legalFixed: true, terms: false, text: true, media: true } };
    expect(importReviewAfterBrokerEdit(broker, l, "legal")).toEqual({ importReview: "REQUIRED" });
    expect(importReviewAfterBrokerEdit(broker, l, "terms")).toEqual({});
    expect(importReviewAfterBrokerEdit(broker, l, "media")).toEqual({ importReview: "REQUIRED" });
    expect(importReviewAfterBrokerEdit({ ...broker, role: "ADMIN" }, l, "legal")).toEqual({});
    expect(importReviewAfterBrokerEdit(broker, { ...l, importReview: "REQUIRED" }, "legal")).toEqual({});
  });
  it("deal terms are never imported → editing only them keeps the review DONE (F5)", () => {
    const broker = { id: "b", role: "BROKER" as const, officeId: "o" };
    const unit = { importReview: "DONE", importScope: "unit", ptype: null, importedParts: { legalFixed: true, terms: true, text: true, media: true } };
    for (const k of ["deposit", "rent", "sale", "mgmtFee", "moveIn", "dealType"]) expect(importReviewAfterBrokerEdit(broker, unit, "legal", [k])).toEqual({});
    expect(importReviewAfterBrokerEdit(broker, unit, "legal", ["deposit", "rent", "mgmtFee", "moveIn", "dealType"])).toEqual({});
    expect(importReviewAfterBrokerEdit(broker, unit, "legal", ["rent", "floor"])).toEqual({ importReview: "REQUIRED" });
    expect(importReviewAfterBrokerEdit(broker, unit, "legal", ["addr"])).toEqual({ importReview: "REQUIRED" });
    // building scope: floor / direction only count when they were imported (legalExtra)
    const bld = { ...unit, importScope: "building", importedParts: { ...unit.importedParts, legalExtra: [] } };
    expect(importReviewAfterBrokerEdit(broker, bld, "legal", ["floor"])).toEqual({});
    expect(importReviewAfterBrokerEdit(broker, bld, "legal", ["parking"])).toEqual({ importReview: "REQUIRED" });
    expect(importReviewAfterBrokerEdit(broker, { ...bld, importedParts: { ...bld.importedParts, legalExtra: ["floor"] } }, "legal", ["floor"])).toEqual({ importReview: "REQUIRED" });
    expect(importReviewAfterBrokerEdit(broker, bld, "est", ["price"])).toEqual({});
    expect(importReviewAfterBrokerEdit(broker, bld, "est", ["km"])).toEqual({ importReview: "REQUIRED" });
    // terms / text / media unchanged: any edit of an imported part
    expect(importReviewAfterBrokerEdit(broker, unit, "terms")).toEqual({ importReview: "REQUIRED" });
  });
});
