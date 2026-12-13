import { describe, expect, it } from "vitest";
import { inquiryRef, parseInquiryRef } from "@/lib/inquiry-ref";

describe("inquiry reference number (Q-XXXXXX)", () => {
  it("is Q- + the last 6 id characters, upper-cased", () => {
    expect(inquiryRef("cmabc123xyz9k2")).toBe("Q-XYZ9K2");
  });
  it("parses back to the lower-case id suffix, with or without the dash", () => {
    expect(parseInquiryRef("Q-XYZ9K2")).toBe("xyz9k2");
    expect(parseInquiryRef(" qxyz9k2 ")).toBe("xyz9k2");
    expect(parseInquiryRef("R-00012")).toBeNull();
    expect(parseInquiryRef("12")).toBeNull();
    expect(parseInquiryRef("Q-12345")).toBeNull();
  });
  it("round-trips", () => {
    const id = "clx9q0abcdefgh7m3p";
    expect(id.endsWith(parseInquiryRef(inquiryRef(id))!)).toBe(true);
  });
});

import { cnyRefAmount } from "@/components/customer/format";
describe("reference yuan amount", () => {
  it("rounds won ÷ rate to whole yuan with grouping; off when rate is 0", () => {
    expect(cnyRefAmount(1_500_000, 190)).toBe("7,895");
    expect(cnyRefAmount(BigInt(350_000_000), 190)).toBe("1,842,105");
    expect(cnyRefAmount(1_500_000, 0)).toBeNull();
    expect(cnyRefAmount(0, 190)).toBeNull();
  });
});
