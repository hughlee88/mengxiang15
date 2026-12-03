/**
 * 운영 준비 점검 — what is missing before the app is usable (Korean report, src/server/ops/readiness.ts).
 *
 *   dev / host:  npm run check:ready
 *   image:       node dist/check-ready.js        (npm run build:scripts bundles it)
 *   compose:     docker compose run --rm app node dist/check-ready.js
 *
 * Reads ./.env when present (existing environment variables win). Migration folder: ./prisma/migrations (or
 * M15_MIGRATIONS_DIR). Exit code 1 when any [실패] item exists, else 0. Changes nothing (writes and deletes one probe
 * file in STORAGE_DIR / MEDIA_TMP_DIR).
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { getDb } from "@/server/db";
import { formatReport, runReadiness } from "@/server/ops/readiness";

if (existsSync(".env")) process.loadEnvFile(".env");

async function main(): Promise<number> {
  const env = process.env as Record<string, string | undefined>;
  const migrationsDir = env.M15_MIGRATIONS_DIR ?? path.resolve("prisma", "migrations");
  const db = env.DATABASE_URL ? getDb() : null;
  try {
    const checks = await runReadiness(db, env, { migrationsDir: existsSync(migrationsDir) ? migrationsDir : null });
    const r = formatReport(checks);
    console.log(r.text);
    return r.fails ? 1 : 0;
  } finally {
    if (db) await db.$disconnect().catch(() => {});
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((e) => {
    console.error("점검 중 오류:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  });
