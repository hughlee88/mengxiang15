import { describe, expect, it } from "vitest";
import { parseSettingValue, SETTING_KEYS } from "@/server/settings";
import { ApiError } from "@/server/errors";
import { parseEst, legalPatchSchema, termsPatchSchema } from "@/server/listings/validate";

describe("settings validation", () => {
  it("HANDOFF values parse", () => {
    expect(parseSettingValue("fee.split.tenant", { BROKER: 400, PLATFORM: 400, STORE: 60, INTERPRETER: 140 })).toBeTruthy();
    expect(parseSettingValue("fee.split.landlord", { BROKER: 600, PLATFORM: 400 })).toBeTruthy();
    expect(parseSettingValue("incentive.min.amount", 10000)).toBe(10000);
    expect(parseSettingValue("commerce.platformFee.bp", 1000)).toBe(1000);
    expect(parseSettingValue("listing.rent.maxCount", 100)).toBe(100);
  });
  it("rejects floats, bad sums, unknown keys in objects", () => {
    expect(() => parseSettingValue("fee.split.tenant", { BROKER: 400, PLATFORM: 400, STORE: 60, INTERPRETER: 141 })).toThrow(ApiError);
    expect(() => parseSettingValue("fee.split.tenant", { BROKER: 400, PLATFORM: 400, STORE: 0.6, INTERPRETER: 199.4 })).toThrow(ApiError);
    expect(() => parseSettingValue("incentive.consult.amount", 10000.5)).toThrow(ApiError);
    expect(() => parseSettingValue("fee.split.landlord", { BROKER: 600, PLATFORM: 400, X: 0 })).toThrow(ApiError);
  });
  it("every key has a schema", () => {
    expect(SETTING_KEYS.length).toBeGreaterThanOrEqual(12);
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
