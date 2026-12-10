import { describe, expect, it } from "vitest";
import { missingLegal } from "@/lib/legal";

const office = { name: "示例公认中介事务所", addr: "济州市", tel: "064-000-0000", regNo: "示例-00000", brokerName: "示例 中介师" };
const fullRent = {
  addr: "济州市 老衡洞", areaM2: 33, objType: "MULTI_HOUSEHOLD", dealType: "MONTHLY", deposit: 1000000, rent: 850000, sale: null,
  mgmtFee: 70000, mgmtItems: "水费", floorsTotal: 8, floor: "6楼", approvalDate: "2016-05-20", direction: "S", rooms: 1, baths: 1, moveIn: "随时", parking: "1辆",
};
const keys = (r: ReturnType<typeof missingLegal>) => r.map((m) => m.key);

describe("missingLegal (port of demo)", () => {
  it("complete rental listing has nothing missing", () => {
    expect(missingLegal({ ptype: null, legal: fullRent }, office)).toEqual([]);
  });

  it("deposit/rent/sale/mgmtItems are not individually required", () => {
    expect(missingLegal({ ptype: null, legal: { ...fullRent, mgmtItems: null, sale: null, deposit: null } }, office)).toEqual([]);
  });

  it("empty string and null both count as missing; 0 does not", () => {
    const r = missingLegal({ ptype: null, legal: { ...fullRent, floor: "", direction: null, mgmtFee: 0 } }, office);
    expect(keys(r)).toEqual(["floor", "direction"]);
    expect(r[0]!.label).toBe("해당 층");
  });

  it("price: rent or deposit > 0 for non-sale", () => {
    expect(keys(missingLegal({ ptype: null, legal: { ...fullRent, rent: 0, deposit: 0 } }, office))).toEqual(["price"]);
    expect(keys(missingLegal({ ptype: null, legal: { ...fullRent, rent: null, deposit: 500000 } }, office))).toEqual([]);
    expect(missingLegal({ ptype: null, legal: { ...fullRent, rent: null, deposit: null } }, office).at(-1)!.label).toBe("가격");
  });

  it("price: sale > 0 when dealType is 매매", () => {
    const sale = { ...fullRent, dealType: "SALE", rent: 850000, sale: null };
    expect(keys(missingLegal({ ptype: "apt", legal: sale }, office))).toEqual(["price"]);
    expect(missingLegal({ ptype: "apt", legal: { ...sale, sale: BigInt(350_000_000) } }, office)).toEqual([]);
  });

  it("land skips building-only ★ items", () => {
    const land = { addr: "济州市", areaM2: 1650, objType: "LAND", dealType: "SALE", sale: 500_000_000 };
    expect(missingLegal({ ptype: "land", legal: land }, office)).toEqual([]);
    // the same data on a building type reports every ★ item except mgmtItems
    expect(keys(missingLegal({ ptype: "house", legal: land }, office))).toEqual([
      "mgmtFee", "floorsTotal", "floor", "approvalDate", "direction", "rooms", "baths", "moveIn", "parking",
    ]);
  });

  it("missing dealType is reported and price falls back to rent/deposit", () => {
    expect(keys(missingLegal({ ptype: null, legal: { ...fullRent, dealType: null } }, office))).toEqual(["dealType"]);
  });

  it("office: all 5 fields required, whitespace is blank", () => {
    const r = missingLegal({ ptype: null, legal: fullRent }, { ...office, tel: "  ", regNo: "" });
    expect(keys(r)).toEqual(["office.tel", "office.regNo"]);
    expect(keys(missingLegal({ ptype: null, legal: fullRent }, null))).toEqual([
      "office.name", "office.addr", "office.tel", "office.regNo", "office.brokerName",
    ]);
  });

  it("order: legal items, then price, then office", () => {
    const r = missingLegal({ ptype: null, legal: { addr: "", dealType: "MONTHLY" } }, { name: "x" });
    expect(r[0]!.key).toBe("addr");
    const iPrice = keys(r).indexOf("price");
    expect(iPrice).toBeGreaterThan(keys(r).indexOf("parking"));
    expect(iPrice).toBeLessThan(keys(r).indexOf("office.addr"));
  });
});

describe("rent listings: minimum rental period is required (owner decision 2026-12-10)", () => {
  it("sec rent without terms.minMonths (null / 0 / blank) → missing 'terms.minMonths' with the Korean label", () => {
    for (const minMonths of [null, undefined, 0, ""]) {
      const r = missingLegal({ ptype: null, sec: "rent", legal: fullRent, terms: { minMonths } }, office);
      expect(keys(r)).toEqual(["terms.minMonths"]);
      expect(r[0]!.label).toBe("임대인 최소 요구 기간(개월)");
    }
    expect(keys(missingLegal({ ptype: null, sec: "rent", legal: fullRent }, office))).toEqual(["terms.minMonths"]);
  });
  it("filled (≥ 1 month) → nothing missing; estate listings never need it", () => {
    expect(missingLegal({ ptype: null, sec: "rent", legal: fullRent, terms: { minMonths: 1 } }, office)).toEqual([]);
    expect(missingLegal({ ptype: null, sec: "estate", legal: fullRent, terms: { minMonths: null } }, office)).toEqual([]);
  });
  it("comes after the price and before the office items", () => {
    const r = keys(missingLegal({ ptype: null, sec: "rent", legal: { ...fullRent, rent: null, deposit: null }, terms: {} }, {}));
    expect(r.indexOf("terms.minMonths")).toBe(r.indexOf("price") + 1);
    expect(r.indexOf("terms.minMonths")).toBeLessThan(r.indexOf("office.name"));
  });
});
