import { authed, json } from "@/server/http";
import { runJobsOnce } from "@/server/jobs";

/** POST /api/admin/jobs/run — ADMIN: one worker tick now (translations, 15-minute reminders, notification outbox, media processing) */
export const POST = authed({ action: "jobs:run" }, async () => json(await runJobsOnce()));
