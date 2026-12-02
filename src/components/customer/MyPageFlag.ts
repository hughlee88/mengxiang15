/**
 * Feature flags read by pages (server only): `mypage` (customer 마이페이지 + favorite hearts) and `stats` (admin 통계).
 * Same source as the backend (feature_flags table, ADMIN-editable); a missing row = off. Call after `connection()` /
 * inside a Suspense boundary (request-time data).
 */
import { getDb } from "@/server/db";

export type PageFlag = "mypage" | "stats";

export async function featureEnabled(key: PageFlag): Promise<boolean> {
  try {
    const f = await getDb().featureFlag.findUnique({ where: { key }, select: { enabled: true } });
    return !!f?.enabled;
  } catch {
    return false;
  }
}
