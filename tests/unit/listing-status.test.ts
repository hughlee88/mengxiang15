import { describe, expect, it } from "vitest";
import { planTransition, statusAfterEdit } from "@/server/listings/status";
import { ApiError } from "@/server/errors";
import type { MissingItem } from "@/lib/legal";

const none: MissingItem[] = [];
const missing: MissingItem[] = [{ key: "direction", label: "방향" }];

function err(fn: () => unknown): ApiError {
  try {
    fn();
  } catch (e) {
    return e as ApiError;
  }
  throw new Error("expected throw");
}

describe("listing status transitions", () => {
  it("draft → pending → approved → hidden → approved", () => {
    expect(planTransition("BROKER", "submit", "draft", { missing })).toBe("pending");
    expect(planTransition("ADMIN", "approve", "pending", { missing: none })).toBe("approved");
    expect(planTransition("ADMIN", "hide", "approved", { missing: none })).toBe("hidden");
    expect(planTransition("ADMIN", "unhide", "hidden", { missing: none })).toBe("approved");
  });
  it("approve is blocked while legal items are missing", () => {
    const e = err(() => planTransition("ADMIN", "approve", "pending", { missing }));
    expect(e.status).toBe(422);
    expect(e.code).toBe("LEGAL_INCOMPLETE");
    expect(e.message).toContain("방향");
    expect(err(() => planTransition("ADMIN", "unhide", "hidden", { missing })).code).toBe("LEGAL_INCOMPLETE");
  });
  it("only ADMIN approves / rejects / hides", () => {
    for (const a of ["approve", "reject", "hide"] as const) expect(err(() => planTransition("BROKER", a, a === "hide" ? "approved" : "pending", { missing: none, reason: "x" })).status).toBe(403);
    expect(err(() => planTransition("INTERPRETER", "submit", "draft", { missing: none })).status).toBe(403);
  });
  it("reject needs a reason and returns to draft", () => {
    expect(err(() => planTransition("ADMIN", "reject", "pending", { missing: none, reason: "  " })).code).toBe("REASON_REQUIRED");
    expect(planTransition("ADMIN", "reject", "pending", { missing: none, reason: "사진 부족" })).toBe("draft");
  });
  it("invalid source states", () => {
    expect(err(() => planTransition("ADMIN", "approve", "draft", { missing: none })).code).toBe("INVALID_TRANSITION");
    expect(err(() => planTransition("BROKER", "submit", "approved", { missing: none })).code).toBe("INVALID_TRANSITION");
    expect(err(() => planTransition("ADMIN", "hide", "pending", { missing: none })).code).toBe("INVALID_TRANSITION");
  });
  it("withdraw back to draft from pending/approved/hidden", () => {
    for (const s of ["pending", "approved", "hidden"] as const) expect(planTransition("BROKER", "withdraw", s, { missing: none })).toBe("draft");
    expect(err(() => planTransition("BROKER", "withdraw", "draft", { missing: none })).code).toBe("INVALID_TRANSITION");
  });
  it("broker edits of legal/terms/est on a published listing require re-approval", () => {
    expect(statusAfterEdit("BROKER", "approved", ["legal"])).toBe("pending");
    expect(statusAfterEdit("BROKER", "hidden", ["terms"])).toBe("pending");
    expect(statusAfterEdit("BROKER", "approved", ["area", "media"])).toBe("approved");
    expect(statusAfterEdit("BROKER", "draft", ["legal"])).toBe("draft");
    expect(statusAfterEdit("ADMIN", "approved", ["area"])).toBe("approved");
  });
});

describe("계약 완료(비공개) (owner decision 2026-12-13)", () => {
  it("approved → contracted → approved: BROKER and ADMIN; others 403", () => {
    for (const r of ["BROKER", "ADMIN"] as const) {
      expect(planTransition(r, "close_contract", "approved", { missing: none })).toBe("contracted");
      expect(planTransition(r, "relist", "contracted", { missing: none })).toBe("approved");
    }
    for (const r of ["INTERPRETER", "STORE", "CUSTOMER"] as const) {
      expect(err(() => planTransition(r, "close_contract", "approved", { missing: none })).status).toBe(403);
      expect(err(() => planTransition(r, "relist", "contracted", { missing: none })).status).toBe(403);
    }
  });
  it("only from approved / contracted; withdraw also from contracted; relist re-checks legal and import review", () => {
    for (const s of ["draft", "pending", "hidden"] as const) expect(err(() => planTransition("ADMIN", "close_contract", s, { missing: none })).code).toBe("INVALID_TRANSITION");
    expect(err(() => planTransition("BROKER", "relist", "hidden", { missing: none })).code).toBe("INVALID_TRANSITION");
    expect(planTransition("BROKER", "withdraw", "contracted", { missing: none })).toBe("draft");
    expect(err(() => planTransition("BROKER", "relist", "contracted", { missing })).code).toBe("LEGAL_INCOMPLETE");
    expect(err(() => planTransition("BROKER", "relist", "contracted", { missing: none, importReviewRequired: true })).code).toBe("IMPORT_REVIEW_REQUIRED");
    expect(err(() => planTransition("BROKER", "relist", "contracted", { missing: none, legalUnconfirmed: true })).code).toBe("LEGAL_NOT_CONFIRMED");
    // closing never needs anything
    expect(planTransition("BROKER", "close_contract", "approved", { missing, importReviewRequired: true, legalUnconfirmed: true })).toBe("contracted");
  });
  it("a broker edit of legal / terms on a contracted listing needs re-approval; shared fields do not", () => {
    expect(statusAfterEdit("BROKER", "contracted", ["terms"])).toBe("pending");
    expect(statusAfterEdit("BROKER", "contracted", ["area", "media"])).toBe("contracted");
  });
});

describe("required 임대 조건 (rent: minimum rental period, owner decision 2026-12-10)", () => {
  const minMonths: MissingItem[] = [{ key: "terms.minMonths", label: "임대인 최소 요구 기간(개월)" }];
  it("submit is blocked (422 TERMS_INCOMPLETE) while it is missing; other missing legal items do not block submit", () => {
    const e = err(() => planTransition("BROKER", "submit", "draft", { missing: [...missing, ...minMonths] }));
    expect([e.status, e.code]).toEqual([422, "TERMS_INCOMPLETE"]);
    expect(e.message).toContain("임대인 최소 요구 기간");
    expect(e.details).toEqual({ missing: minMonths });
    expect(err(() => planTransition("ADMIN", "submit", "draft", { missing: minMonths })).code).toBe("TERMS_INCOMPLETE");
    expect(planTransition("BROKER", "submit", "draft", { missing })).toBe("pending");
  });
  it("approve and unhide are blocked too (it is part of missingLegal)", () => {
    expect(err(() => planTransition("ADMIN", "approve", "pending", { missing: minMonths })).code).toBe("LEGAL_INCOMPLETE");
    expect(err(() => planTransition("ADMIN", "unhide", "hidden", { missing: minMonths })).code).toBe("LEGAL_INCOMPLETE");
  });
  it("no retroactive hiding: an approved listing missing it can still be hidden or withdrawn, and an edit does not unpublish it", () => {
    expect(planTransition("ADMIN", "hide", "approved", { missing: minMonths })).toBe("hidden");
    expect(planTransition("BROKER", "withdraw", "approved", { missing: minMonths })).toBe("draft");
    expect(statusAfterEdit("BROKER", "approved", ["area"])).toBe("approved");
  });
});
