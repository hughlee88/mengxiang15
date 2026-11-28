/**
 * Versioned business settings (table `settings`). Rows are append-only: a change inserts a new row with a
 * later effectiveFrom, so the table itself is the change history (who/when/why).
 * There are NO code defaults — a missing setting is an error. Initial values are inserted by the
 * `initial_settings` migration (HANDOFF 3.6 / 4장) and can be changed by ADMIN via /api/admin/settings.
 */
import { z } from "zod";
import { ApiError } from "./errors";
import { writeAudit } from "./audit";
import type { Db, Role } from "./db";

const won = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const perMille = z.number().int().min(0).max(1000);
const bp = z.number().int().min(0).max(10000);

const sumTo1000 = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0) === 1000;

export const SETTING_SCHEMAS = {
  /** 임차인 측 수수료 분배 (per-mille): 중개사 4 : 플랫폼 4 : QR매장 0.6 : 통역원 1.4 */
  "fee.split.tenant": z
    .object({ BROKER: perMille, PLATFORM: perMille, STORE: perMille, INTERPRETER: perMille })
    .strict()
    .refine(sumTo1000, "합계는 1000이어야 합니다"),
  /** 임대인 측 수수료 분배 (per-mille): 중개사 6 : 플랫폼 4 */
  "fee.split.landlord": z.object({ BROKER: perMille, PLATFORM: perMille }).strict().refine(sumTo1000, "합계는 1000이어야 합니다"),
  /** 상담 진행 시 매장 인센티브 (원) */
  "incentive.consult.amount": won,
  /** 계약 건 매장 인센티브 최소 보장액 (원) */
  "incentive.min.amount": won,
  /** 쇼핑·여행 플랫폼 수수료 (bp, 1000 = 10%) — 부가세 별도 */
  "commerce.platformFee.bp": bp,
  /** 플랫폼 수수료에 대한 부가세율 (bp) */
  "commerce.vat.bp": bp,
  /** 주택 임대차 거래금액 = 보증금 + 월세 × monthlyMultiplier; < fallbackThreshold 이면 × fallbackMultiplier */
  "rent.txAmount": z.object({ monthlyMultiplier: z.number().int().positive(), fallbackMultiplier: z.number().int().positive(), fallbackThreshold: won }).strict(),
  /** 임대 매물 최대 등록 수 */
  "listing.rent.maxCount": z.number().int().positive().max(100000),
  /** 매물 동영상 최대 길이(초) */
  "media.video.maxSeconds": z.number().int().positive().max(600),
  /** 문의 무응답 재알림 (분) */
  "inquiry.reminder.minutes": z.number().int().positive().max(1440),
  /** 정산 지급 기한: 익월 N일 이전 */
  "payout.dueDay": z.number().int().min(1).max(28),
  /** 개인정보 수집·이용 동의 문구 버전 */
  "consent.currentVersion": z.string().min(1).max(40),
} as const;

export type SettingKey = keyof typeof SETTING_SCHEMAS;
export type SettingValue<K extends SettingKey> = z.infer<(typeof SETTING_SCHEMAS)[K]>;

export const SETTING_KEYS = Object.keys(SETTING_SCHEMAS) as SettingKey[];

export function isSettingKey(k: string): k is SettingKey {
  return k in SETTING_SCHEMAS;
}

export function parseSettingValue<K extends SettingKey>(key: K, value: unknown): SettingValue<K> {
  const r = SETTING_SCHEMAS[key].safeParse(value);
  if (!r.success) throw new ApiError(400, "INVALID_SETTING", `설정값이 올바르지 않습니다: ${key}`, r.error.issues);
  return r.data as SettingValue<K>;
}

type SettingsDb = Pick<Db, "setting">;

export async function getSettingRow(db: SettingsDb, key: SettingKey, at = new Date()) {
  return db.setting.findFirst({ where: { key, effectiveFrom: { lte: at } }, orderBy: { effectiveFrom: "desc" } });
}

export async function getSetting<K extends SettingKey>(db: SettingsDb, key: K, at = new Date()): Promise<SettingValue<K>> {
  const row = await getSettingRow(db, key, at);
  if (!row) throw new ApiError(500, "SETTING_MISSING", `설정값이 없습니다: ${key}`);
  return parseSettingValue(key, row.value);
}

export async function setSetting<K extends SettingKey>(
  db: Pick<Db, "setting" | "auditLog" | "piiAccessLog">,
  key: K,
  value: unknown,
  actor: { id: string; role: Role },
  opts: { reason?: string; effectiveFrom?: Date; ip?: string } = {},
) {
  const parsed = parseSettingValue(key, value);
  const before = await getSettingRow(db, key);
  const row = await db.setting.create({
    data: { key, value: parsed as never, effectiveFrom: opts.effectiveFrom ?? new Date(), changedBy: actor.id, reason: opts.reason ?? null },
  });
  await writeAudit(db, { actor, action: "settings.change", targetType: "setting", targetId: key, before: before?.value ?? null, after: { value: parsed, effectiveFrom: row.effectiveFrom, reason: opts.reason } , ip: opts.ip });
  return row;
}
