/**
 * 시험 운영 체험용 예시 데이터 넣기 (src/server/ops/trial-demo.ts). Refuses unless NODE_ENV=production AND TRIAL_MODE=1.
 *
 *   host (production build):  NODE_ENV=production TRIAL_MODE=1 npm run trial:demo
 *   image:                    node dist/trial-demo.js      (media from dist/demo-media, copied by build:scripts)
 *
 * Needs the first ADMIN (npm run admin:create). Idempotent. Optional TRIAL_DEMO_PASSWORD = password of the demo accounts
 * (otherwise a random one is generated on first creation and printed once). DEMO_MEDIA_DIR overrides the media folder.
 * Reads ./.env when present (existing environment variables win). Exit codes: 0 ok · 1 error / refused.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { getDb } from "@/server/db";
import { ApiError } from "@/server/errors";
import { assertTrialDemoAllowed, insertTrialDemo } from "@/server/ops/trial-demo";

if (existsSync(".env")) process.loadEnvFile(".env");

function mediaDir(): string {
  const candidates = [process.env.DEMO_MEDIA_DIR, path.resolve(__dirname, "demo-media"), path.resolve("dist", "demo-media"), path.resolve("demo", "media"), path.resolve(__dirname, "..", "demo", "media")];
  for (const c of candidates) if (c && existsSync(path.join(c, "r1.mp4"))) return c;
  return process.env.DEMO_MEDIA_DIR ?? path.resolve("demo", "media");
}

async function main(): Promise<number> {
  assertTrialDemoAllowed();
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL 이 설정되지 않았습니다.");
    return 1;
  }
  const r = await insertTrialDemo(getDb(), { demoMediaDir: mediaDir(), log: (s) => console.log(s) });
  for (const x of r.created) console.log(`  + ${x}`);
  if (r.skipped.length) console.log(`  (이미 있어서 그대로 둠: ${r.skipped.length}건)`);
  console.log("\n체험용 계정 (관리 화면 /admin/login):");
  for (const a of r.accounts) console.log(`  ${a.email}  ${a.role}  ${a.name}`);
  if (r.passwordSource === "generated") console.log(`\n새 계정 비밀번호 (한 번만 표시됩니다): ${r.password}`);
  else if (r.passwordSource === "env") console.log("\n비밀번호: TRIAL_DEMO_PASSWORD 값 (모든 체험용 계정에 적용)");
  else console.log("\n비밀번호: 처음 만들 때 표시한 값 그대로입니다. 바꾸려면 TRIAL_DEMO_PASSWORD 를 넣고 다시 실행하세요.");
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
