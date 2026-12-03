/**
 * Background worker (same image as the app, different command):
 *   dev:  npm run worker                      (tsx, reads .env)
 *   prod: npm run build:worker → node dist/worker.js
 * Every WORKER_INTERVAL_MS (default 30 s, allowed 5–300 s) it runs one tick: machine-translation jobs, 15-minute
 * inquiry reminders, notification outbox delivery, cleanup of unsubmitted 我要卖 photos (24 h), media processing (video transcode + poster, photo downscale +
 * thumbnails; src/server/jobs.ts). Several workers may run in parallel — every job claims its rows atomically
 * (media: per-row advisory lock). SIGTERM / SIGINT finish the current tick and exit.
 */
import { existsSync } from "node:fs";
import { getDb } from "@/server/db";
import { runJobsOnce } from "@/server/jobs";
import { isTrialMode, trialModeIgnored } from "@/server/trial";

// dev convenience: read .env when present (production gets env from docker compose; existing variables win)
if (existsSync(".env")) process.loadEnvFile(".env");

const DEFAULT_INTERVAL_MS = 30_000;
const intervalMs = (() => {
  const v = Number(process.env.WORKER_INTERVAL_MS ?? DEFAULT_INTERVAL_MS);
  return Number.isFinite(v) ? Math.min(Math.max(v, 5_000), 300_000) : DEFAULT_INTERVAL_MS;
})();
const once = process.argv.includes("--once");

let stopping = false;
let timer: NodeJS.Timeout | null = null;
let wake: (() => void) | null = null;

function stop(sig: string) {
  if (stopping) return;
  stopping = true;
  console.log(`[worker] ${sig} — finishing current tick`);
  if (timer) clearTimeout(timer);
  wake?.();
}
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));

async function tick() {
  const r = await runJobsOnce();
  const busy = JSON.stringify([r.translations, r.reminders, r.notifications, r.sellPhotos, r.media]);
  if (r.errors.length || /"(claimed|reminded|sent|processed|failed|retry|deleted)":[1-9]/.test(busy)) console.log(`[worker] tick ${r.ms}ms`, busy, r.errors.length ? r.errors : "");
}

async function main() {
  console.log(`[worker] start (interval ${intervalMs} ms${once ? ", once" : ""})`);
  if (isTrialMode()) console.log("[worker] TRIAL_MODE=1 — 시험 운영: dev 발송함·dev 번역 허용 (실제 발송 없음)");
  else if (trialModeIgnored()) console.warn("[worker] TRIAL_MODE is set but ignored (needs NODE_ENV=production and the value 1)");
  do {
    try {
      await tick();
    } catch (e) {
      console.error("[worker] tick failed", e);
    }
    if (once || stopping) break;
    await new Promise<void>((resolve) => {
      wake = resolve;
      timer = setTimeout(resolve, intervalMs);
    });
  } while (!stopping);
  await getDb().$disconnect();
  console.log("[worker] stopped");
}

main().catch((e) => {
  console.error("[worker] fatal", e);
  process.exit(1);
});
