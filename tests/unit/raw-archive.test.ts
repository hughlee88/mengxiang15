/**
 * 원본 보관 / DB 백업 — pure helpers (no DB): ZIP paths, batch code, batch state window, pg env, file name, RBAC.
 */
import { describe, expect, it } from "vitest";
import { batchState, normalizeCode, planZipPaths, zipSegment } from "@/server/raw/archive";
import { backupFilename, pgEnvFromUrl } from "@/server/ops/db-backup";
import { can, ROLE_PERMISSIONS, type Role } from "@/server/rbac/permissions";
import { parseSettingValue } from "@/server/settings";
import { ApiError } from "@/server/errors";

describe("ZIP paths", () => {
  it("<listingNo>_<propertyNo>/<category|raw>/<originalName>, Windows-safe, unique", () => {
    const p = planZipPaths([
      { id: "a", listingNo: "R-00012", propertyNo: "P-00003", category: "main", originalName: "거실.jpg" },
      { id: "b", listingNo: "R-00012", propertyNo: "P-00003", category: "main", originalName: "거실.jpg" },
      { id: "c", listingNo: "R-00012", propertyNo: "P-00003", category: "main", originalName: "거실.JPG" },
      { id: "d", listingNo: "R-00013", propertyNo: null, category: "raw", originalName: 'a:b*c?"<>|.mp4' },
      { id: "e", listingNo: "R-00013", propertyNo: null, category: "raw", originalName: "..." },
      { id: "f", listingNo: "R-00013", propertyNo: null, category: "raw", originalName: "manifest.csv" },
    ]);
    expect(p).toEqual([
      "R-00012_P-00003/main/거실.jpg",
      "R-00012_P-00003/main/거실 (2).jpg",
      "R-00012_P-00003/main/거실 (3).JPG",
      "R-00013/raw/a_b_c_____.mp4",
      "R-00013/raw/e.bin",
      "R-00013/raw/manifest.csv",
    ]);
  });
  it("segments never contain separators or control characters", () => {
    expect(zipSegment("../../etc/passwd\u0000", "x")).toBe("_.._etc_passwd");
    expect(zipSegment("  ", "fallback")).toBe("fallback");
    expect(zipSegment("a".repeat(300) + ".jpeg", "x")).toHaveLength(150);
    expect(zipSegment("a".repeat(300) + ".jpeg", "x").endsWith(".jpeg")).toBe(true);
  });
});

describe("batch code + state", () => {
  it("typed codes are normalized", () => {
    expect(normalizeCode("abcd efgh")).toBe("ABCD-EFGH");
    expect(normalizeCode(" ABCD-EFGH ")).toBe("ABCD-EFGH");
    expect(normalizeCode("abc")).toBe("ABC");
  });
  it("ready → downloaded (until window end) → expired; purged is final", () => {
    const dl = new Date("2026-12-01T00:00:00Z");
    expect(batchState({ purgedAt: null, downloadCompletedAt: null }, 7).state).toBe("ready");
    expect(batchState({ purgedAt: null, downloadCompletedAt: dl }, 7, new Date("2026-12-08T00:00:00Z")).state).toBe("downloaded");
    expect(batchState({ purgedAt: null, downloadCompletedAt: dl }, 7, new Date("2026-12-08T00:00:01Z")).state).toBe("expired");
    expect(batchState({ purgedAt: dl, downloadCompletedAt: dl }, 7, new Date("2027-01-01T00:00:00Z")).state).toBe("purged");
  });
  it("settings: raw.archive.minAgeDays / purgeWindowDays are integers", () => {
    expect(parseSettingValue("raw.archive.minAgeDays", 30)).toBe(30);
    expect(parseSettingValue("raw.archive.purgeWindowDays", 7)).toBe(7);
    expect(() => parseSettingValue("raw.archive.minAgeDays", 1.5)).toThrow(ApiError);
    expect(() => parseSettingValue("raw.archive.purgeWindowDays", 0)).toThrow(ApiError);
  });
});

describe("DB backup helpers", () => {
  it("file name in KST", () => {
    expect(backupFilename(new Date("2026-12-05T15:04:00Z"))).toBe("m15-db-20261206-0004.dump");
  });
  it("DATABASE_URL → PG* env (password never on the command line), prisma params dropped", () => {
    expect(pgEnvFromUrl("postgresql://m15:p%40ss@db.internal:6543/m15?schema=public&sslmode=require&connection_limit=5")).toEqual({
      PGHOST: "db.internal", PGPORT: "6543", PGDATABASE: "m15", PGUSER: "m15", PGPASSWORD: "p@ss", PGSSLMODE: "require",
    });
    expect(() => pgEnvFromUrl("mysql://x@y/z")).toThrow(ApiError);
  });
});

describe("RBAC: 원본 보관 / DB 백업 are ADMIN only", () => {
  it("only ADMIN has archive:manage and db:backup", () => {
    for (const r of Object.keys(ROLE_PERMISSIONS) as Role[]) {
      expect(can(r, "archive:manage")).toBe(r === "ADMIN");
      expect(can(r, "db:backup")).toBe(r === "ADMIN");
    }
  });
});
