/** 숙박시설 (2026-12-15): rent 중개대상물 종류 + estate 유형 — labels, default legal type, est items, fee class */
import { describe, expect, it } from "vitest";
import { EST_FIELDS, OBJ_TYPES, PROPERTY_TYPES, defaultLegalFor, estFieldsFor } from "@/lib/listing-fields";
import zh from "@/i18n/zh-CN.json";
import ko from "@/i18n/ko.json";

describe("숙박시설", () => {
  it("sits between 상가 and 토지 in both lists, with Chinese and Korean labels", () => {
    expect(Object.keys(PROPERTY_TYPES)).toEqual(["apt", "house", "officetel", "shop", "accommodation", "land"]);
    expect(Object.keys(OBJ_TYPES).slice(-3)).toEqual(["SHOP", "ACCOMMODATION", "LAND"]);
    expect(PROPERTY_TYPES.accommodation).toEqual({ ko: "숙박시설", zh: "住宿设施" });
    expect((zh as Record<string, string>)["ptype.accommodation"]).toBe("住宿设施");
    expect((ko as Record<string, string>)["ptype.accommodation"]).toBe("숙박시설");
    expect((zh as Record<string, string>)["obj.ACCOMMODATION"]).toBe("住宿设施");
  });
  it("a new 숙박시설 sale listing defaults to 중개대상물 종류 숙박시설 and asks land + building items", () => {
    expect(defaultLegalFor("estate", "accommodation")).toEqual({ objType: "ACCOMMODATION", dealType: "SALE" });
    expect(estFieldsFor({ ptype: "accommodation" })).toBe(EST_FIELDS.house);
  });
});
