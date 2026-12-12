/**
 * One tick of the background work. Called by the worker loop (worker/index.ts) every WORKER_INTERVAL_MS and by
 * POST /api/admin/jobs/run (ADMIN, dev/tests). Each job is independent: a failure is reported, the others still run.
 * Media processing runs last (CPU heavy, one video per tick) so notifications are never delayed by a transcode.
 */
import { getDb, type Db } from "./db";
import { runInquiryReminders, sendPendingNotifications } from "./notify/service";
import { runTranslationJobs } from "./translate/jobs";
import { runMediaJobs } from "./media/pipeline";
import { cleanupSellPhotos } from "./inquiries/sell-photos";
import { runTravelCommissionOverdue, runTravelResultNeeded } from "./travel/bookings";
import { runGeocodeBackfill } from "./geo/sync";

export interface JobsTick {
  translations: unknown;
  reminders: unknown;
  notifications: unknown;
  /** video transcoding / photo downscale + thumbnails (src/server/media/pipeline.ts) */
  media: unknown;
  /** 我要卖 photos never linked to an inquiry, deleted after SELL_PHOTO.UNUSED_RETENTION_MS */
  sellPhotos: unknown;
  /** unpaid travel-agency commission of a final booking after its due date → agency + ADMIN notice, once per booking per KST day */
  travelCommission: unknown;
  /** travel bookings still 예약 확정 after the service date → 결과 입력 필요 notice, once per booking per KST day */
  travelResult: unknown;
  /** missing map points of listings / tours / partners from their Korean address (Kakao; skipped without KAKAO_REST_API_KEY) */
  geocode: unknown;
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
  const travelCommission = await safe("travelCommission", () => runTravelCommissionOverdue({ db }));
  const travelResult = await safe("travelResult", () => runTravelResultNeeded({ db }));
  const notifications = await safe("notifications", () => sendPendingNotifications({ db }));
  const sellPhotos = await safe("sellPhotos", () => cleanupSellPhotos({ db }));
  const geocode = await safe("geocode", () => runGeocodeBackfill({ db }));
  const media = await safe("media", async () => {
    const r = await runMediaJobs({ db });
    // per-item failures are recorded on the row / audit log; surface them in the tick report too
    for (const e of r.errors) errors.push(`media ${e}`);
    return { videos: r.videos, photos: r.photos };
  });
  return { translations, reminders, travelCommission, travelResult, notifications, sellPhotos, geocode, media, errors, ms: Date.now() - t0 };
}
