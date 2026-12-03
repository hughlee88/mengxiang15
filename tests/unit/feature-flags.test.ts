/** 기능 켜기/끄기 API: ADMIN only (route RBAC + service check), known keys only. */
import { describe, expect, it } from "vitest";
import { FEATURE_FLAG_KEYS, isFeatureFlagKey } from "@/lib/feature-flags";
import { ApiError } from "@/server/errors";
import { listFeatureFlags, setFeatureFlag } from "@/server/flags";
import { can, type Role } from "@/server/rbac/permissions";

const ROLES: Role[] = ["ADMIN", "BROKER", "INTERPRETER", "STORE", "AGENCY", "ADVERTISER", "SELLER", "CUSTOMER"];
/** a db that fails the test if touched */
const noDb = new Proxy({}, { get: () => { throw new Error("DB must not be touched"); } }) as never;

async function code(p: Promise<unknown>) {
  try {
    await p;
    return null;
  } catch (e) {
    return e instanceof ApiError ? e.code : String(e);
  }
}

describe("feature flags", () => {
  it("known flags: autoTranslate, stats, mypage", () => {
    expect([...FEATURE_FLAG_KEYS].sort()).toEqual(["autoTranslate", "mypage", "stats"]);
    expect(isFeatureFlagKey("stats")).toBe(true);
    expect(isFeatureFlagKey("__proto__")).toBe(false);
  });

  it("route actions (settings:read / settings:write) are ADMIN-only", () => {
    for (const r of ROLES) {
      expect(can(r, "settings:write")).toBe(r === "ADMIN");
      expect(can(r, "settings:read")).toBe(r === "ADMIN");
    }
  });

  it("service refuses every non-ADMIN role before touching the DB", async () => {
    for (const role of ROLES.filter((r) => r !== "ADMIN")) {
      expect(await code(setFeatureFlag({ id: "u", role }, "stats", { enabled: true }, null, noDb))).toBe("FORBIDDEN");
      expect(await code(listFeatureFlags({ id: "u", role }, noDb))).toBe("FORBIDDEN");
    }
  });

  it("unknown key → 404, bad body → validation error (no DB)", async () => {
    expect(await code(setFeatureFlag({ id: "a", role: "ADMIN" }, "nope", { enabled: true }, null, noDb))).toBe("NOT_FOUND");
    await expect(setFeatureFlag({ id: "a", role: "ADMIN" }, "stats", { enabled: "yes" }, null, noDb)).rejects.toThrow();
  });
});
