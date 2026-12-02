/**
 * One tick of the background work. Called by the worker loop (worker/index.ts) every WORKER_INTERVAL_MS and by
 * POST /api/admin/jobs/run (ADMIN, dev/tests). Each job is independent: a failure is reported, the others still run.
 */
import { getDb, type Db } from "./db";
import { runInquiryReminders, sendPendingNotifications } from "./notify/service";
import { runTranslationJobs } from "./translate/jobs";

export interface JobsTick {
  translations: unknown;
  reminders: unknown;
  notifications: unknown;
  errors: string[];
  ms: number;
}

export async function runJobsOnce(db: Db = getDb()): Promise<JobsTick> {
  const t0 = Date.now();
  const errors: string[] = [];
  const safe = async <T>(name: string, f: () => Promise<T>): Promise<T | null> => {
    try {
      return await f();
    } catch (e) {
      errors.push(`${name}: ${e instanceof Error ? e.message : String(e)}`);
      console.error(`[jobs] ${name} failed`, e);
      return null;
    }
  };
  const translations = await safe("translations", () => runTranslationJobs({ db }));
  // reminders before delivery, so a reminder created in this tick is sent in the same tick
  const reminders = await safe("reminders", () => runInquiryReminders({ db }));
  const notifications = await safe("notifications", () => sendPendingNotifications({ db }));
  return { translations, reminders, notifications, errors, ms: Date.now() - t0 };
}
