/**
 * Broker / approval workflow fixes (2026-12-13), pure parts: contact masking for brokers, broker 종료 blocked while a
 * contract awaits confirmation, hard price minimum on listings.
 */
import { describe, expect, it } from "vitest";
import { allowedTransitionsFor, brokerCloseBlocked, contactMaskedFor, maskPhone, maskWechat } from "@/server/inquiries/rules";
import { legalPatchSchema, MIN_PRICE_WON } from "@/server/listings/validate";

describe("broker sees customer contact masked (owner decision 2026-12-13)", () => {
  it("only BROKER is masked", () => {
    expect(contactMaskedFor("BROKER")).toBe(true);
    for (const r of ["ADMIN", "INTERPRETER", "AGENCY"] as const) expect(contactMaskedFor(r)).toBe(false);
  });
  it("wechat keeps first 2 / last 2; phone keeps the last 4 digits", () => {
    expect(maskWechat("demo_wechat_01")).toBe("de******01");
    expect(maskWechat("demo_wechat_01")).not.toContain("wechat");
    expect(maskPhone("010-1234-5678")).toBe("***-****-5678");
    expect(maskPhone("+86 138 0013 8000")).toBe("+** *** **** 8000");
    expect(maskPhone("1234")).toBe("1234");
  });
});

describe("broker 종료 while the contract awaits confirmation", () => {
  it("blocked only for BROKER → CLOSED with a SUBMITTED contract", () => {
    expect(brokerCloseBlocked("BROKER", "CLOSED", "SUBMITTED")).toBe(true);
    expect(brokerCloseBlocked("BROKER", "CLOSED", "REJECTED")).toBe(false);
    expect(brokerCloseBlocked("BROKER", "CLOSED", "CONFIRMED")).toBe(false);
    expect(brokerCloseBlocked("BROKER", "CLOSED", null)).toBe(false);
    expect(brokerCloseBlocked("ADMIN", "CLOSED", "SUBMITTED")).toBe(false);
  });
  it("allowedTransitionsFor hides 종료 for the broker", () => {
    expect(allowedTransitionsFor("BROKER", "CONTACTED", null)).toEqual(["CLOSED"]);
    expect(allowedTransitionsFor("BROKER", "CONTACTED", "SUBMITTED")).toEqual([]);
    expect(allowedTransitionsFor("ADMIN", "CONTACTED", "SUBMITTED")).toContain("CLOSED");
  });
});

describe("listing price hard minimum", () => {
  it("0 and empty are fine; 1 – 9,999원 rejected with a clear message; 10,000원 ok", () => {
    expect(legalPatchSchema.parse({ deposit: 0, rent: "", sale: null })).toEqual({ deposit: BigInt(0), rent: null, sale: null });
    expect(legalPatchSchema.parse({ rent: MIN_PRICE_WON })).toEqual({ rent: BigInt(10_000) });
    for (const k of ["deposit", "rent", "sale"] as const) {
      const r = legalPatchSchema.safeParse({ [k]: 50 });
      expect(r.success).toBe(false);
      expect(r.error!.issues[0]!.path).toEqual([k]);
      expect(r.error!.issues[0]!.message).toMatch(/너무 작습니다.*원 단위/);
    }
    expect(legalPatchSchema.safeParse({ mgmtFee: 5000 }).success).toBe(true); // 관리비 is not a price
  });
});
