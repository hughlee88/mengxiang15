/**
 * Feature flags (feature_flags table, ADMIN-editable). A missing row = off.
 * API handlers behind a flag answer 404 FEATURE_DISABLED while it is off.
 */
import { ApiError } from "./errors";
import type { Db, Tx } from "./db";

export async function isFeatureEnabled(db: Db | Tx, key: string): Promise<boolean> {
  const f = await db.featureFlag.findUnique({ where: { key }, select: { enabled: true } });
  return !!f?.enabled;
}

export const featureDisabled = (key: string) => new ApiError(404, "FEATURE_DISABLED", "이 기능은 아직 열리지 않았습니다.", { flag: key });

export async function requireFeature(db: Db | Tx, key: string): Promise<void> {
  if (!(await isFeatureEnabled(db, key))) throw featureDisabled(key);
}
