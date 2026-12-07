/**
 * 샘플 매물 등록 (src/server/ops/sample-listings.ts).
 *
 *   image:  node dist/sample-listings.js <dir>        (<dir>/manifest.json + media files)
 *   host:   npm run sample:listings -- <dir>
 *
 * SAMPLE_REPLACE=1 deletes and recreates listings that already exist. Needs the first ADMIN.
 * Exit codes: 0 ok · 1 error / refused.
 */
import { existsSync } from "node:fs";
import { getDb } from "@/server/db";
import { ApiError } from "@/server/errors";
import { importSampleListings } from "@/server/ops/sample-listings";

if (existsSync(".env")) process.loadEnvFile(".env");

async function main(): Promise<number> {
  const dir = process.argv[2];
  if (!dir || !existsSync(dir)) {
    console.error("사용법: node dist/sample-listings.js <폴더>  (폴더 안에 manifest.json)");
    return 1;
  }
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL 이 설정되지 않았습니다.");
    return 1;
  }
  const r = await importSampleListings(getDb(), { dir, replace: process.env.SAMPLE_REPLACE === "1", log: (s) => console.log(s) });
  for (const x of r.created) console.log(`  + ${x}`);
  for (const x of r.replaced) console.log(`  ~ 다시 만듦: ${x}`);
  for (const x of r.skipped) console.log(`  = 그대로 둠: ${x}`);
  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((e) => {
    console.error(e instanceof ApiError ? `거절: ${e.message} [${e.code}]` : `오류: ${e instanceof Error ? e.message : e}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      if (process.env.DATABASE_URL) await getDb().$disconnect();
    } catch {
      // ignore
    }
  });
