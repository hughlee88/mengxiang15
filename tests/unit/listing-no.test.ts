import { describe, expect, it } from "vitest";
import { formatListingNo, parseListingNo } from "@/server/listings/number";
import { listingSearchFilter } from "@/server/listings/service";

describe("물건 번호 (listingNo)", () => {
  it("formats R-/E- with 5 zero-padded digits, more digits when needed", () => {
    expect(formatListingNo("rent", 12)).toBe("R-00012");
    expect(formatListingNo("estate", BigInt(3))).toBe("E-00003");
    expect(formatListingNo("rent", 123456)).toBe("R-123456");
    expect(() => formatListingNo("rent", 0)).toThrow();
  });
  it("parses what customers / staff type", () => {
    for (const s of ["R-00012", "r12", "R 12", "R-0012", " r-12 ", "R_12"]) expect(parseListingNo(s)).toEqual({ listingNo: "R-00012", sec: "rent" });
    expect(parseListingNo("e7")).toEqual({ listingNo: "E-00007", sec: "estate" });
    for (const s of ["", "R-", "X-00012", "R-0", "12", "R-12a", "R--12", null, undefined]) expect(parseListingNo(s as string)).toBeNull();
  });
  it("?q= search: number → exact match; bare digits → both secs; text → number/title substring", () => {
    expect(listingSearchFilter(undefined)).toBeNull();
    expect(listingSearchFilter("  ")).toBeNull();
    expect(listingSearchFilter("r12")).toEqual({ listingNo: "R-00012" });
    expect(listingSearchFilter("12")).toEqual({ listingNo: { in: ["R-00012", "E-00012"] } });
    expect(listingSearchFilter("0")).toEqual({ id: "__none__" });
    const t = listingSearchFilter("노형") as { OR: unknown[] };
    expect(t.OR).toHaveLength(2);
    expect(JSON.stringify(t)).toContain("노형");
  });
});
