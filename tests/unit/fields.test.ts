import { describe, expect, it } from "vitest";
import { canEditGroup, editableGroups, forbiddenListingFields, i18nGroupFor } from "@/server/rbac/fields";

describe("listing field permissions (demo fld/canEdit)", () => {
  it("legal/terms/est are broker-only", () => {
    expect(forbiddenListingFields("BROKER", { legal: { rent: 1 }, terms: { minMonths: 1 }, est: { km: 1 } })).toEqual([]);
    expect(forbiddenListingFields("ADMIN", { legal: { rent: 1, addr: "x" }, terms: { penalty: 1 } })).toEqual(["legal.rent", "legal.addr", "terms.penalty"]);
    expect(forbiddenListingFields("INTERPRETER", { est: { km: 1 } })).toEqual(["est.km"]);
  });
  it("area is shared by ADMIN and BROKER", () => {
    expect(forbiddenListingFields("ADMIN", { area: "yeon" })).toEqual([]);
    expect(forbiddenListingFields("BROKER", { area: "yeon" })).toEqual([]);
    expect(forbiddenListingFields("INTERPRETER", { area: "yeon" })).toEqual(["area"]);
  });
  it("unknown / protected keys are rejected (no mass assignment)", () => {
    expect(forbiddenListingFields("BROKER", { status: "approved", officeId: "o2" })).toEqual(["status", "officeId"]);
    expect(forbiddenListingFields("ADMIN", { approvedBy: "x" })).toEqual(["approvedBy"]);
  });
  it("undefined keys are ignored", () => {
    expect(forbiddenListingFields("ADMIN", { legal: undefined, area: "other" })).toEqual([]);
  });
  it("i18n: Korean original = ADMIN+BROKER, translations & review = ADMIN+INTERPRETER", () => {
    expect(i18nGroupFor("ko")).toBe("i18n:original");
    expect(i18nGroupFor("zh-CN")).toBe("i18n:translation");
    expect(i18nGroupFor("en")).toBe("i18n:translation");
    expect(canEditGroup("BROKER", "i18n:original")).toBe(true);
    expect(canEditGroup("BROKER", "i18n:translation")).toBe(false);
    expect(canEditGroup("BROKER", "i18n:review")).toBe(false);
    expect(canEditGroup("INTERPRETER", "i18n:translation")).toBe(true);
    expect(canEditGroup("INTERPRETER", "i18n:original")).toBe(false);
    expect(canEditGroup("ADMIN", "i18n:review")).toBe(true);
  });
  it("media (photo order) is shared", () => {
    expect(canEditGroup("ADMIN", "media")).toBe(true);
    expect(canEditGroup("BROKER", "media")).toBe(true);
    expect(canEditGroup("INTERPRETER", "media")).toBe(false);
  });
  it("editableGroups hint", () => {
    expect(editableGroups("INTERPRETER")).toEqual(["i18n:translation", "i18n:review"]);
    expect(editableGroups("STORE")).toEqual([]);
  });
});
