/**
 * 사업자 정보 (settings key `business.info`, see src/lib/business-info.ts).
 *  - ADMIN: GET / PUT /api/admin/business-info (PUT needs a complete, valid object + reason; new settings version + audit)
 *  - public: GET /api/public/business-info → legally displayed fields only (publicBusinessInfo whitelist)
 */
import { businessInfoSchema, isConfigured, publicBusinessInfo, type BusinessInfo, type InfoLang, type PublicBusinessInfo } from "@/lib/business-info";
import { ApiError } from "./errors";
import { getSettingRow, parseSettingValue, setSetting } from "./settings";
import type { Db, Role } from "./db";

type SettingsDb = Pick<Db, "setting">;

/** current stored value ({} when not configured; null when the migration row is missing) */
export async function getBusinessInfoSetting(db: SettingsDb, at = new Date()) {
  const row = await getSettingRow(db, "business.info", at);
  if (!row) return { value: null, row: null };
  return { value: parseSettingValue("business.info", row.value), row };
}

/** ADMIN view: full stored object (incl. privacy officer title) + version metadata */
export async function getBusinessInfoAdmin(db: SettingsDb) {
  const { value, row } = await getBusinessInfoSetting(db);
  return {
    configured: isConfigured(value),
    value: isConfigured(value) ? value : null,
    effectiveFrom: row?.effectiveFrom.toISOString() ?? null,
    changedBy: row?.changedBy ?? null,
    reason: row?.reason ?? null,
  };
}

/** JSON without undefined keys (optional fields left empty are not stored) */
function clean(v: BusinessInfo): BusinessInfo {
  return JSON.parse(JSON.stringify(v)) as BusinessInfo;
}

/** PUT: validates the complete object (400 VALIDATION with field issues), stores a new version, audits (settings.change) */
export async function putBusinessInfo(
  db: Pick<Db, "setting" | "auditLog" | "piiAccessLog">,
  body: unknown,
  actor: { id: string; role: Role },
  opts: { reason: string; ip?: string },
) {
  if (actor.role !== "ADMIN") throw new ApiError(403, "FORBIDDEN", "운영자만 사업자 정보를 바꿀 수 있습니다.");
  const r = businessInfoSchema.safeParse(body);
  if (!r.success) throw new ApiError(400, "VALIDATION", "사업자 정보 입력값이 올바르지 않습니다.", r.error.issues);
  await setSetting(db, "business.info", clean(r.data), actor, { reason: opts.reason, ip: opts.ip });
  return getBusinessInfoAdmin(db);
}

/** public (customer) view — null when not configured or when the setting cannot be read */
export async function getPublicBusinessInfo(db: SettingsDb, lang: InfoLang): Promise<PublicBusinessInfo | null> {
  try {
    const { value } = await getBusinessInfoSetting(db);
    return publicBusinessInfo(value, lang);
  } catch {
    return null;
  }
}
