/**
 * B1: `prisma migrate deploy` must work in the production image (production dependencies only, no .env file).
 * prisma.config.ts loads .env with process.loadEnvFile when the file exists — no dotenv import — and dotenv itself is
 * a production dependency (prisma/seed.ts and older images).
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

let dir = "";
const saved = { ...process.env };

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "m15-prisma-config-"));
});
afterAll(async () => {
  process.env = saved;
  vi.restoreAllMocks();
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function loadConfigModule(cwd: string) {
  vi.resetModules();
  const spy = vi.spyOn(process, "cwd").mockReturnValue(cwd);
  try {
    return await import("../../prisma.config");
  } finally {
    spy.mockRestore();
  }
}

describe("prisma.config.ts", () => {
  it("does not import dotenv (works with production dependencies only)", () => {
    const src = readFileSync(path.resolve("prisma.config.ts"), "utf8");
    expect(src).not.toMatch(/from\s+["']dotenv|import\s+["']dotenv|require\(["']dotenv/);
  });

  it("without a .env file: loads nothing, does not throw, takes DATABASE_URL from the environment", async () => {
    process.env.DATABASE_URL = "postgresql://env-only/db";
    const m = await loadConfigModule(dir);
    expect(m.loadDotEnv(path.join(dir, ".env"))).toBe(false);
    expect(m.default.datasource?.url).toBe("postgresql://env-only/db");
  });

  it("with a .env file: fills missing variables, never overrides the environment", async () => {
    const file = path.join(dir, ".env");
    await writeFile(file, 'DATABASE_URL="postgresql://from-file/db"\nM15_CFG_TEST_ONLY=from-file\n');
    process.env.DATABASE_URL = "postgresql://from-env/db";
    delete process.env.M15_CFG_TEST_ONLY;
    const m = await loadConfigModule(dir);
    expect(process.env.M15_CFG_TEST_ONLY).toBe("from-file");
    expect(m.default.datasource?.url).toBe("postgresql://from-env/db");

    delete process.env.DATABASE_URL;
    const m2 = await loadConfigModule(dir);
    expect(m2.default.datasource?.url).toBe("postgresql://from-file/db");
  });

  it("dotenv is a production dependency with the same pinned version in the lockfile", () => {
    const pkg = JSON.parse(readFileSync(path.resolve("package.json"), "utf8"));
    const lock = JSON.parse(readFileSync(path.resolve("package-lock.json"), "utf8"));
    expect(pkg.devDependencies?.dotenv).toBeUndefined();
    expect(pkg.dependencies.dotenv).toMatch(/^\d+\.\d+\.\d+$/);
    expect(lock.packages["node_modules/dotenv"].version).toBe(pkg.dependencies.dotenv);
    expect(lock.packages["node_modules/dotenv"].dev).toBeUndefined();
  });
});
