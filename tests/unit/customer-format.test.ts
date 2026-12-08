import { describe, expect, it } from "vitest";
import { translator } from "@/i18n";
import { listingFacts, priceLine, readableWon } from "@/components/customer/format";

describe("readableWon — customer money text", () => {
  it("ko: 만 / 억 units for exact multiples of 10,000", () => {
    expect(readableWon(1_500_000, "ko")).toBe("150만 원");
    expect(readableWon(15_000_000, "ko")).toBe("1,500만 원");
    expect(readableWon(10_000, "ko")).toBe("1만 원");
    expect(readableWon(350_000_000, "ko")).toBe("3억 5,000만 원");
    expect(readableWon(300_000_000, "ko")).toBe("3억 원");
    expect(readableWon(1_200_000_000_0, "ko")).toBe("120억 원");
  });
  it("ko: full number when not a multiple of 10,000 (never rounded)", () => {
    expect(readableWon(1_234_567, "ko")).toBe("1,234,567원");
    expect(readableWon(5_000, "ko")).toBe("5,000원");
    expect(readableWon(0, "ko")).toBe("0원");
  });
  it("zh-CN: 万 / 亿 with 韩元", () => {
    expect(readableWon(1_500_000, "zh-CN")).toBe("150万韩元");
    expect(readableWon(15_000_000, "zh-CN")).toBe("1500万韩元");
    expect(readableWon(350_000_000, "zh-CN")).toBe("3.5亿韩元");
    expect(readableWon(325_000_000, "zh-CN")).toBe("3.25亿韩元");
    expect(readableWon(300_000_000, "zh-CN")).toBe("3亿韩元");
    expect(readableWon(352_340_000, "zh-CN")).toBe("3亿5234万韩元");
    expect(readableWon(1_234_567, "zh-CN")).toBe("1,234,567韩元");
  });
  it("en: keeps the ₩ style; bigint accepted", () => {
    expect(readableWon(1_500_000, "en")).toBe("₩1,500,000");
    expect(readableWon(BigInt(1_500_000), "ko")).toBe("150만 원");
  });
});

describe("priceLine", () => {
  const rent = { sec: "rent" as const, dealType: "MONTHLY" as const, rent: 1_500_000, deposit: 1_500_000, sale: null };
  it("rent: monthly rent + deposit per locale", () => {
    expect(priceLine(rent, translator("zh-CN"), "zh-CN")).toEqual(["月租150万韩元", "押金150万韩元"]);
    expect(priceLine(rent, translator("ko"), "ko")).toEqual(["월 150만 원", "보증금 150만 원"]);
    expect(priceLine(rent, translator("en"), "en")).toEqual(["₩1,500,000/mo", "Deposit ₩1,500,000"]);
  });
  it("sale: 억 / 亿", () => {
    const sale = { sec: "estate" as const, dealType: "SALE" as const, rent: null, deposit: null, sale: 350_000_000 };
    expect(priceLine(sale, translator("ko"), "ko")[0]).toBe("3억 5,000만 원");
    expect(priceLine(sale, translator("zh-CN"), "zh-CN")[0]).toBe("3.5亿韩元");
  });
  it("missing rent → negotiable text, no deposit when unknown", () => {
    expect(priceLine({ ...rent, rent: null, deposit: null }, translator("zh-CN"), "zh-CN")).toEqual(["租金面议", ""]);
  });
});

describe("listingFacts", () => {
  it("keeps only values that exist, in a fixed order", () => {
    expect(listingFacts({ parking: "1대", areaM2: 33, rooms: 1, baths: null, floor: "6층" })).toEqual([
      { key: "rooms", value: "1" },
      { key: "areaM2", value: "33㎡" },
      { key: "floor", value: "6층" },
      { key: "parking", value: "1대" },
    ]);
    expect(listingFacts({ areaM2: 25.5 })).toEqual([{ key: "areaM2", value: "25.5㎡" }]);
    expect(listingFacts({ rooms: 0, baths: undefined, floor: " ", areaM2: 0 })).toEqual([]);
  });
});
