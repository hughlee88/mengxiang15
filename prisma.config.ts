import { existsSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "prisma/config";

/**
 * Load `.env` (if present) WITHOUT depending on the dotenv package: the production image runs `prisma migrate deploy`
 * with production dependencies only and its environment comes from the container (no .env file at all).
 * process.loadEnvFile (Node ≥ 20.12) never overrides variables that are already set, like dotenv/config.
 */
export function loadDotEnv(file = path.resolve(process.cwd(), ".env")): boolean {
  if (!existsSync(file) || typeof process.loadEnvFile !== "function") return false;
  try {
    process.loadEnvFile(file);
    return true;
  } catch {
    // unreadable / malformed .env → behave as if absent (the environment may already carry DATABASE_URL)
    return false;
  }
}

loadDotEnv();

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    seed: "tsx prisma/seed.ts",
  },
  datasource: {
    // `prisma generate` (postinstall, CI) does not need a database; migrate/seed fail loudly if it is unset.
    url: process.env.DATABASE_URL ?? "",
  },
});
