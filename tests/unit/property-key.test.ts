import { describe, expect, it } from "vitest";
import {
  cleanPropertyInput, normalizeAddrBase, normalizeBuildingKey, normalizeDong, normalizeHo, normalizePropertyKey, parsePropertyNo,
  parsePropertyText, propertyDisplay, propertyKeys, propertySearchTokens, storedPropertyDisplay,
} from "@/lib/property-key";

const MODNI = { addrBase: "제주시 노형동 925-1", buildingName: "모드니하우스", ho: "201" };

describe("normalizePropertyKey — same unit, many spellings", () => {
  const k = normalizePropertyKey(MODNI);

  it("structured variants are identical", () => {
    for (const v of [
      { addrBase: "노형동 925-1", buildingName: "모드니 하우스", ho: "201호" },
      { addrBase: "제주특별자치도 제주시 노형동 925-1", buildingName: "모드니하우스", ho: "201" },
      { addrBase: "노형동 925-1번지", buildingName: "모드니하우스", ho: "0201" },
      { addrBase: "노형동 925 - 1", buildingName: " 모드니  하우스 ", ho: "2층 201호" },
      { addrBase: "노형동 925‐1", buildingName: "모드니하우스", ho: "제201호" },
      { addrBase: "노형동 925-1", buildingName: "모드니하우스201", ho: "" },
      { addrBase: "노형동 925-1", buildingName: "모드니하우스201호", ho: null },
      { addrBase: "노형동 925-1", buildingName: "모드니·하우스", ho: "２０１" },
    ])
      expect(normalizePropertyKey(v), JSON.stringify(v)).toBe(k);
  });

  it("free-text variants with the address", () => {
    expect(normalizePropertyKey("제주시 노형동 925-1 모드니하우스 2층 201호")).toBe(k);
    expect(normalizePropertyKey("제주특별자치도 제주시 노형동 925-1번지 모드니 하우스 201호")).toBe(k);
    expect(normalizePropertyKey("노형동 925-1, 모드니하우스 201")).toBe(k);
  });

  it("free-text variants without the address equal each other", () => {
    const a = normalizePropertyKey("모드니 하우스 201호");
    expect(normalizePropertyKey("모드니하우스201")).toBe(a);
    expect(normalizePropertyKey("모드니하우스 201")).toBe(a);
    expect(normalizePropertyKey("모드니하우스201호")).toBe(a);
    expect(normalizePropertyKey({ buildingName: "모드니하우스", ho: "201호" })).toBe(a);
    expect(a).toBe("|모드니하우스||201");
  });

  it("different units / addresses / buildings differ", () => {
    expect(normalizePropertyKey({ ...MODNI, ho: "301" })).not.toBe(k);
    expect(normalizePropertyKey({ ...MODNI, ho: "2010" })).not.toBe(k);
    expect(normalizePropertyKey({ ...MODNI, addrBase: "노형동 92-51" })).not.toBe(k);
    expect(normalizePropertyKey({ ...MODNI, addrBase: "연동 925-1" })).not.toBe(k);
    expect(normalizePropertyKey({ ...MODNI, buildingName: "모드니하우스2" , ho: "201" })).not.toBe(k);
    expect(normalizePropertyKey({ ...MODNI, dong: "101" })).not.toBe(k);
    expect(normalizePropertyKey({ ...MODNI, ho: "B201" })).not.toBe(k);
  });

  it("동 variants", () => {
    const a = normalizePropertyKey({ addrBase: "연동 1", buildingName: "아파트", dong: "101동", ho: "1203호" });
    expect(normalizePropertyKey({ addrBase: "연동 1", buildingName: "아파트", dong: "101", ho: "1203" })).toBe(a);
    expect(normalizePropertyKey({ addrBase: "연동 1", buildingName: "아파트", dong: "제101동", ho: "1203" })).toBe(a);
    expect(normalizePropertyKey("제주시 연동 1 아파트 101동 1203호")).toBe(a);
    expect(normalizePropertyKey({ addrBase: "연동 1", buildingName: "아파트", dong: "A동", ho: "1" })).toBe(normalizePropertyKey({ addrBase: "연동 1", buildingName: "아파트", dong: "a", ho: "1" }));
  });
});

describe("buildingKey — units of one building", () => {
  it("201호 and 301호 share the building key but not the unit key", () => {
    const a = propertyKeys({ ...MODNI, ho: "201호" });
    const b = propertyKeys({ ...MODNI, ho: "301호" });
    expect(a.buildingKey).toBe(b.buildingKey);
    expect(a.normalizedKey).not.toBe(b.normalizedKey);
    expect(normalizeBuildingKey("모드니하우스 201호")).toBe(normalizeBuildingKey("모드니 하우스 301호"));
    expect(normalizeBuildingKey("제주시 노형동 925-1 모드니하우스 2층 201호")).toBe(a.buildingKey);
  });
  it("different 동 → different building key", () => {
    expect(normalizeBuildingKey({ ...MODNI, dong: "101" })).not.toBe(normalizeBuildingKey({ ...MODNI, dong: "102" }));
  });
  it("normalizedKey starts with buildingKey", () => {
    const a = propertyKeys(MODNI);
    expect(a.normalizedKey.startsWith(a.buildingKey + "|")).toBe(true);
  });
});

describe("parts", () => {
  it("normalizeHo", () => {
    expect(normalizeHo("201호")).toBe("201");
    expect(normalizeHo(" 2층 201 호")).toBe("201");
    expect(normalizeHo("0201")).toBe("201");
    expect(normalizeHo("지하1호")).toBe("b1");
    expect(normalizeHo("B01")).toBe("b1");
    expect(normalizeHo("")).toBe("");
  });
  it("normalizeDong", () => {
    expect(normalizeDong("101동")).toBe("101");
    expect(normalizeDong("A동")).toBe("a");
    expect(normalizeDong(null)).toBe("");
  });
  it("normalizeAddrBase keeps the lot hyphen and drops sido/sigungu", () => {
    expect(normalizeAddrBase("제주특별자치도 제주시 노형동 925-1")).toBe("노형동925-1");
    expect(normalizeAddrBase("노형동 925번지")).toBe("노형동925");
    expect(normalizeAddrBase("제주시 노형로 123")).toBe("노형로123");
    expect(normalizeAddrBase("서귀포시")).toBe("서귀포시"); // a lone token is kept
  });
  it("parsePropertyText", () => {
    expect(parsePropertyText("제주시 노형동 925-1 모드니하우스 2층 201호")).toEqual({ addrBase: "노형동 925-1", buildingName: "모드니하우스", dong: "", ho: "201호" });
    expect(parsePropertyText("모드니하우스201")).toEqual({ addrBase: "", buildingName: "모드니하우스", dong: "", ho: "201" });
    expect(parsePropertyText("연동 1 아파트 101동 1203호")).toEqual({ addrBase: "연동 1", buildingName: "아파트", dong: "101동", ho: "1203호" });
  });
  it("display / clean / propertyNo", () => {
    const c = cleanPropertyInput({ addrBase: " 노형동  925-1 ", buildingName: "모드니하우스", dong: "101동", ho: "201호" });
    expect(c).toEqual({ sido: null, sigungu: null, addrBase: "노형동 925-1", buildingName: "모드니하우스", dong: "101", ho: "201" });
    expect(propertyDisplay({ ...c, sigungu: "제주시" })).toBe("제주시 노형동 925-1 모드니하우스 101동 201호");
    expect(parsePropertyNo("p12")).toBe("P-00012");
    expect(parsePropertyNo("P-00012")).toBe("P-00012");
    expect(parsePropertyNo("R-1")).toBeNull();
    expect(parsePropertyNo("P-0")).toBeNull();
  });
});

describe("search tokens (F2/F3) and stored display (F4)", () => {
  it("drops 시·도 / 시·군·구 like the key builder; normalizes 호 / 동 / floors", () => {
    expect(propertySearchTokens("제주특별자치도 제주시 노형동 900-1 모드니하우스 601호")).toEqual(["노형동", "900-1", "모드니하우스", "601"]);
    expect(propertySearchTokens("제주시 노형동 925 - 1번지 모드니 하우스 101동 2층 0601호")).toEqual(["노형동", "925-1", "모드니", "하우스", "101", "601"]);
    expect(propertySearchTokens("제주시")).toEqual(["제주시"]); // region-only query keeps its token
    expect(propertySearchTokens("모드니하우스601호")).toEqual(["모드니하우스601호"]); // concatenated: handled by the parsed branch
    // every token is contained in the unit's normalized key
    const key = normalizePropertyKey({ sigungu: "제주시", addrBase: "노형동 900-1", buildingName: "모드니하우스", ho: "601" });
    for (const t of propertySearchTokens("제주특별자치도 제주시 노형동 900-1 모드니하우스 601호")) expect(key).toContain(t);
    const parsed = propertyKeys(parsePropertyText("모드니하우스601호")).parts;
    expect(parsed).toMatchObject({ building: "모드니하우스", ho: "601" });
  });
  it("preview = what the server stores: suffixes are not doubled", () => {
    expect(storedPropertyDisplay({ addrBase: "노형동 900-1", buildingName: "모드니하우스", dong: "101동", ho: "601호" })).toBe("노형동 900-1 모드니하우스 101동 601호");
    expect(storedPropertyDisplay({ addrBase: "노형동 900-1", buildingName: "모드니하우스", dong: "101", ho: "601" })).toBe("노형동 900-1 모드니하우스 101동 601호");
    expect(storedPropertyDisplay({ addrBase: "노형동 900-1", buildingName: "모드니하우스", dong: "101 동", ho: "제601호" })).toBe("노형동 900-1 모드니하우스 101동 601호");
  });
});
