/**
 * 통계 API (HANDOFF 2.10) — pure parts: KST period resolution, query validation, permission table.
 * The DB flow is in stats-admin-db.test.ts.
 */
import { describe, expect, it } from "vitest";
import { ApiError } from "@/server/errors";
import { can, ROLE_PERMISSIONS, type Role } from "@/server/rbac/permissions";
import { resolveStatsPeriod, statsQuery, STATS_MAX_MONTHS } from "@/server/stats/admin";

const code = (f: () => unknown) => {
  try {
    f();
    return null;
  } catch (e) {
    return e instanceof ApiError ? e.code : (e as Error).constructor.name;
  }
};

describe("stats period (KST)", () => {
  // 2026-11-30 15:00 UTC = 2026-12-01 00:00 KST → current KST month is December
  const now = new Date("2026-11-30T15:00:00Z");

  it("month default = last 12 KST months; boundaries are KST midnight", () => {
    const p = resolveStatsPeriod({ granularity: "month" }, now);
    expect(p.from).toBe("2026-01");
    expect(p.to).toBe("2026-12");
    expect(p.keys).toHaveLength(12);
    expect(p.start.toISOString()).toBe("2025-12-31T15:00:00.000Z");
    expect(p.end.toISOString()).toBe("2026-12-31T15:00:00.000Z");
    expect(p.dateFrom).toBe("2026-01-01");
    expect(p.dateEnd).toBe("2027-01-01");
    // one instant earlier is still November in KST
    expect(resolveStatsPeriod({ granularity: "month" }, new Date("2026-11-30T14:59:59.999Z")).to).toBe("2026-11");
  });

  it("year: YYYY expands to Jan–Dec, keys per year, default = current KST year", () => {
    const p = resolveStatsPeriod({ granularity: "year", from: "2025", to: "2026" }, now);
    expect([p.from, p.to, p.keys]).toEqual(["2025-01", "2026-12", ["2025", "2026"]]);
    const d = resolveStatsPeriod({ granularity: "year" }, new Date("2026-12-31T15:00:00Z")); // 2027-01-01 KST
    expect([d.from, d.to]).toEqual(["2027-01", "2027-12"]);
    const m = resolveStatsPeriod({ granularity: "year", from: "2026-03", to: "2027-02" }, now);
    expect(m.keys).toEqual(["2026", "2027"]);
  });

  it("rejects reversed / too long periods", () => {
    expect(code(() => resolveStatsPeriod({ granularity: "month", from: "2026-11", to: "2026-10" }, now))).toBe("BAD_PERIOD");
    expect(code(() => resolveStatsPeriod({ granularity: "month", from: "2010-01", to: "2026-10" }, now))).toBe("PERIOD_TOO_LONG");
    const ok = resolveStatsPeriod({ granularity: "month", from: "2017-01", to: "2026-12" }, now);
    expect(ok.keys).toHaveLength(STATS_MAX_MONTHS);
  });

  it("query validation", () => {
    expect(statsQuery.parse({})).toEqual({ granularity: "month", n: 50 });
    expect(statsQuery.parse({ n: "200" }).n).toBe(200);
    expect(statsQuery.safeParse({ n: "201" }).success).toBe(false);
    expect(statsQuery.safeParse({ n: "0" }).success).toBe(false);
    expect(statsQuery.safeParse({ granularity: "day" }).success).toBe(false);
    expect(statsQuery.safeParse({ from: "2026-13" }).success).toBe(false);
    expect(statsQuery.safeParse({ from: "2026-1" }).success).toBe(false);
    expect(statsQuery.safeParse({ to: "2026-10-01" }).success).toBe(false);
  });

  it("stats:read is ADMIN only (never STORE)", () => {
    for (const r of Object.keys(ROLE_PERMISSIONS) as Role[]) expect(can(r, "stats:read")).toBe(r === "ADMIN");
  });
});
