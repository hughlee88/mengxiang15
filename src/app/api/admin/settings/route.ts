import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { getSettingRow, SETTING_KEYS } from "@/server/settings";

/** GET /api/admin/settings — current value of every setting (ADMIN) */
export const GET = authed({ action: "settings:read" }, async () => {
  const db = getDb();
  const items = [];
  for (const key of SETTING_KEYS) {
    const r = await getSettingRow(db, key);
    items.push({ key, value: r?.value ?? null, effectiveFrom: r?.effectiveFrom.toISOString() ?? null, changedBy: r?.changedBy ?? null, reason: r?.reason ?? null });
  }
  return json({ items });
});
