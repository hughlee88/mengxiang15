import { describe, expect, it } from "vitest";
import { isSettingKey, parseSettingValue, SETTING_KEYS } from "@/server/settings";
import { ApiError } from "@/server/errors";
import { parseEst, legalPatchSchema, termsPatchSchema } from "@/server/listings/validate";

describe("settings validation", () => {
  it("initial values parse", () => {
    expect(parseSettingValue("tax.vat.bp", 1000)).toBe(1000);
    expect(parseSettingValue("listing.rent.maxCount", 100)).toBe(100);
    expect(parseSettingValue("inquiry.reminder.minutes", 15)).toBe(15);
    // raw upload limits (migration raw_assets): 2 GiB / 50 MiB / 30 MiB
    expect(parseSettingValue("raw.maxBytes.video", 2147483648)).toBe(2 * 1024 ** 3);
    expect(parseSettingValue("raw.maxBytes.photo", 52428800)).toBe(50 * 1024 ** 2);
    expect(parseSettingValue("raw.maxBytes.document", 31457280)).toBe(30 * 1024 ** 2);
  });
  it("raw upload limits must be positive integer bytes", () => {
    expect(() => parseSettingValue("raw.maxBytes.video", 0)).toThrow(ApiError);
    expect(() => parseSettingValue("raw.maxBytes.photo", 1.5)).toThrow(ApiError);
    expect(() => parseSettingValue("raw.maxBytes.document", "30MB")).toThrow(ApiError);
  });
  it("rejects floats and out-of-range values", () => {
    expect(() => parseSettingValue("tax.vat.bp", 10.5)).toThrow(ApiError);
    expect(() => parseSettingValue("tax.vat.bp", 10001)).toThrow(ApiError);
    expect(() => parseSettingValue("payout.dueDay", 0)).toThrow(ApiError);
  });
  it("realestate.adFee.splitBp: QR 매장 / 통역원 bp, platform = rest (Σ ≤ 100%), no other parties", () => {
    expect(isSettingKey("realestate.adFee.splitBp")).toBe(true);
    expect(parseSettingValue("realestate.adFee.splitBp", { STORE: 800, INTERPRETER: 1200 })).toEqual({ STORE: 800, INTERPRETER: 1200 });
    expect(parseSettingValue("realestate.adFee.splitBp", { STORE: 0, INTERPRETER: 10000 })).toEqual({ STORE: 0, INTERPRETER: 10000 });
    for (const bad of [{ STORE: 6000, INTERPRETER: 5000 }, { STORE: 8.5, INTERPRETER: 1200 }, { STORE: -1, INTERPRETER: 1200 }, { STORE: 800 }, { STORE: 800, INTERPRETER: 1200, BROKER: 100 }])
      expect(() => parseSettingValue("realestate.adFee.splitBp", bad)).toThrow(ApiError);
  });
  it("revenue-split values are NOT settings any more (they live in fee_rule_versions / templates)", () => {
    for (const k of ["fee.split.tenant", "fee.split.landlord", "commerce.platformFee.bp", "rent.txAmount", "incentive.consult.amount", "incentive.min.amount", "commerce.vat.bp"]) {
      expect(isSettingKey(k)).toBe(false);
    }
    expect(SETTING_KEYS).toContain("tax.vat.bp");
  });
});

describe("listing input validation", () => {
  it("money fields are integer won", () => {
    expect(legalPatchSchema.parse({ rent: 850000, deposit: "1000000", sale: "" })).toEqual({ rent: BigInt(850000), deposit: BigInt(1000000), sale: null });
    expect(() => legalPatchSchema.parse({ rent: 850000.5 })).toThrow();
    expect(() => termsPatchSchema.parse({ penalty: "3e5" })).toThrow();
  });
  it("trims text, empty → null; validates dates and enums; rejects unknown keys", () => {
    const r = legalPatchSchema.parse({ addr: "  济州市 ", floor: "   ", approvalDate: "2016-05-20", direction: "S", areaM2: 33.5 });
    expect(r.addr).toBe("济州市");
    expect(r.floor).toBeNull();
    expect(r.approvalDate?.toISOString()).toBe("2016-05-20T00:00:00.000Z");
    expect(r.areaM2).toBe("33.5");
    expect(() => legalPatchSchema.parse({ approvalDate: "2016-02-30" })).toThrow();
    expect(() => legalPatchSchema.parse({ direction: "남향" })).toThrow();
    expect(() => legalPatchSchema.parse({ areaM2: 1.234 })).toThrow();
    expect(() => legalPatchSchema.parse({ officeId: "x" })).toThrow();
  });
  it("est keys depend on ptype", () => {
    expect(parseEst("land", { lot: "123-4", km: "12" })).toEqual({ ok: true, value: { lot: "123-4", km: 12 } });
    expect(parseEst("apt", { lot: "123-4" }).ok).toBe(false);
    expect(parseEst("house", { landArea: 330, km: -1 }).ok).toBe(false);
  });
});
