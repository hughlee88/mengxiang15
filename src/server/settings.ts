/**
 * Versioned business settings (table `settings`). Rows are append-only: a change inserts a new row with a
 * later effectiveFrom, so the table itself is the change history (who/when/why).
 * There are NO code defaults — a missing setting is an error. Initial values are inserted by the
 * `initial_settings` migration (VAT renamed to tax.vat.bp by `revenue_split_flexible`) and can be changed by
 * ADMIN via /api/admin/settings.
 */
import { z } from "zod";
import { BP_SCALE } from "@/lib/money";
import { businessInfoSettingSchema } from "@/lib/business-info";
import { ApiError } from "./errors";
import { writeAudit } from "./audit";
import type { Db, Role } from "./db";

const bp = z.number().int().min(0).max(BP_SCALE);
/** refund tier (travel): cancellation ≥ minDaysBefore KST calendar days before the service date → refundBp of the paid amount */
const refundTier = z.object({ minDaysBefore: z.number().int().min(0).max(365), refundBp: bp }).strict();

/** upload size limit in bytes (safe integer; hard ceiling 20 GiB) */
const bytes = z.number().int().positive().max(20 * 1024 ** 3);

/**
 * Non-revenue-split settings only. Revenue-split values (brokerage brackets, rent formula, split ratios,
 * incentives, rounding, commerce fee templates) are versioned in fee_rule_versions / fee_split_templates
 * (src/server/settlement) — see HANDOFF 3.6.
 */
export const SETTING_SCHEMAS = {
  /** 참고 환율 (사업자 결정 2026-12-13, migration customer_contact_display): 1 위안(CNY) = N 원 — customer detail pages add "约 ¥… (参考)" to won prices; 0 = not shown */
  "display.krwPerCny": z.number().int().min(0).max(10000),
  /** 부가세율 (bp, 1000 = 10%) — applied to party fees (수수료 부가세 별도) */
  "tax.vat.bp": bp,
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
  /** 자료 올리기 (원본 파일) 최대 크기 (bytes) — initial 2 GiB / 50 MiB / 30 MiB (migration raw_assets) */
  "raw.maxBytes.video": bytes,
  "raw.maxBytes.photo": bytes,
  "raw.maxBytes.document": bytes,
  /** 원본 보관 (/admin/archive): originals uploaded at least N days ago are offered for export — initial 30 (migration raw_archive) */
  "raw.archive.minAgeDays": z.number().int().min(0).max(3650),
  /** 원본 보관: a downloaded ZIP batch can be confirmed (files removed from the server) only within N days — initial 7 */
  "raw.archive.purgeWindowDays": z.number().int().min(1).max(90),
  /** 같은 방문자가 같은 매장 QR을 다시 스캔해도 이 시간(분) 안에는 한 번만 기록 */
  "scan.dedupe.minutes": z.number().int().min(0).max(7 * 24 * 60),
  /** 최소 체류 기간 계산: 최소 개월 × 이 일수 (HANDOFF 3.3, 초기 28) */
  "inquiry.stay.daysPerMonth": z.number().int().min(1).max(31),
  /** 알림 채널 켜기/끄기 (예: 알림톡 템플릿 심사 전에는 ["EMAIL"]) */
  "notify.channels": z.array(z.enum(["EMAIL", "KAKAO"])).max(2),
  /** 我要卖 (SELL_REQUEST) 첨부 사진 최대 장수 (0 = 사진 받지 않음) — initial 3 (migration agency_names_sell_photos) */
  "sellRequest.maxPhotos": z.number().int().min(0).max(10),
  /** 我要卖 사진 1장 최대 크기 (bytes) — initial 10 MiB; hard ceiling 30 MiB (anonymous upload, processed in-request) */
  "sellRequest.photoMaxBytes": z.number().int().positive().max(30 * 1024 ** 2),
  /**
   * 여행 취소·환불 구간 (사업자 결정 2026-12-05, 법률 검토 대기). Days = KST calendar days between the cancellation request and
   * the service date. Must contain minDaysBefore 0 (same day); distinct minDaysBefore values.
   */
  "refund.travel.tiers": z
    .array(refundTier)
    .min(1)
    .max(20)
    .refine((t) => t.some((x) => x.minDaysBefore === 0), "minDaysBefore 0 (당일) 구간이 있어야 합니다")
    .refine((t) => new Set(t.map((x) => x.minDaysBefore)).size === t.length, "minDaysBefore 값이 중복됩니다"),
  /**
   * 쇼핑 취소·환불 (사업자 결정 2026-12-05, 법률 검토 대기): full refund only on the KST day of receipt and only when the
   * returned item is unopened (staff records the condition); otherwise not cancellable (ADMIN override with reason).
   * beforeReceipt: cancellation before the customer received the item ("full" refund / "none").
   */
  "refund.shop": z
    .object({ fullRefundSameDayUnopened: z.boolean(), otherwise: z.literal("none"), beforeReceipt: z.enum(["full", "none"]) })
    .strict(),
  /** 계정 수 한도 (HANDOFF 2.5, migration account_limits): 운영 중(활성) 중개사무소 수 */
  "account.maxOffices": z.number().int().min(1).max(1000),
  /** 사무소당 활성 공인중개사 계정 수 (대표 1 + 직원 1 = 2) */
  "account.maxBrokersPerOffice": z.number().int().min(1).max(1000),
  /** 활성 통역원 계정 수 */
  "account.maxInterpreters": z.number().int().min(1).max(1000),
  /**
   * 여행사 직접 수납 예약 (사업자 결정 2026-12-09) — refund tiers by KST calendar days between the cancellation date and the
   * service date (cancelled ≥ minDaysBefore days before → refundBp of the prepaid price; same-day / no-show → tier 0) and
   * the platform's share (bp) of the amount the agency keeps because of a cancellation or no-show. Frozen per booking.
   * Initial: ≥3 days 100%, 1–2 days 50%, same day 0%; forfeit platform 50%.
   */
  "travel.booking.policy": z
    .object({
      tiers: z
        .array(refundTier)
        .min(1)
        .max(20)
        .refine((t) => t.some((x) => x.minDaysBefore === 0), "minDaysBefore 0 (당일) 구간이 있어야 합니다")
        .refine((t) => new Set(t.map((x) => x.minDaysBefore)).size === t.length, "minDaysBefore 값이 중복됩니다"),
      forfeitPlatformBp: bp,
    })
    .strict(),
  /** 여행 상품 문의 '결과 미입력' 표시: 접수일과 여행일 중 늦은 날로부터 N일이 지나도 예약 실적·종료 처리가 없으면 (initial 3) */
  "travel.resultMissingDays": z.number().int().min(0).max(365),
  /** 쇼핑·여행 수수료·부가세 끝수 처리 (HANDOFF 3.6 C) — copied into each order snapshot */
  "commerce.rounding": z.object({ mode: z.enum(["FLOOR", "ROUND", "CEIL"]), unit: z.number().int().min(1).max(1000) }).strict(),
  /**
   * 사업자 정보 (전자상거래법 표시 사항·개인정보 보호책임자) — {} until ADMIN enters it (migration business_info; NO values in
   * code or migrations). Edited via /api/admin/business-info; shown by /api/public/business-info and the customer footer.
   */
  "business.info": businessInfoSettingSchema,
  /**
   * 부동산 광고료 배분 (사업자 결정 2026-12-12): share of the broker's ad fee (VAT excluded) per party type code, in bp; the
   * platform (remainder party of the fee rule version) keeps the rest incl. rounding and shares without a payee.
   * Initial {"STORE":800,"INTERPRETER":1200} (migration ad_fee_model). Frozen per contract at confirmation; changes need a
   * reason and cannot be backdated (setSetting).
   */
  "realestate.adFee.splitBp": z
    .object({ STORE: bp, INTERPRETER: bp })
    .strict()
    .refine((v) => v.STORE + v.INTERPRETER <= BP_SCALE, "QR 매장과 통역원 비율의 합이 100%를 넘습니다"),
} as const;

/** settings that must not be backdated (a past effectiveFrom would silently change what earlier confirms should have used) */
const NO_BACKDATE: ReadonlySet<string> = new Set(["realestate.adFee.splitBp"]);
/** clock-skew tolerance for NO_BACKDATE keys (technical) */
const BACKDATE_TOLERANCE_MS = 5 * 60 * 1000;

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
  // JSON round trip: drops keys whose parsed value is undefined (optional object fields left empty)
  const parsed = JSON.parse(JSON.stringify(parseSettingValue(key, value))) as SettingValue<K>;
  if (NO_BACKDATE.has(key)) {
    if (!opts.reason?.trim()) throw new ApiError(400, "REASON_REQUIRED", "변경 사유를 입력하세요.");
    if (opts.effectiveFrom && opts.effectiveFrom.getTime() < Date.now() - BACKDATE_TOLERANCE_MS)
      throw new ApiError(400, "EFFECTIVE_FROM_IN_PAST", "적용 시작일은 과거로 지정할 수 없습니다(소급 적용 불가).");
  }
  const before = await getSettingRow(db, key);
  const row = await db.setting.create({
    data: { key, value: parsed as never, effectiveFrom: opts.effectiveFrom ?? new Date(), changedBy: actor.id, reason: opts.reason ?? null },
  });
  await writeAudit(db, { actor, action: "settings.change", targetType: "setting", targetId: key, before: before?.value ?? null, after: { value: parsed, effectiveFrom: row.effectiveFrom, reason: opts.reason } , ip: opts.ip });
  return row;
}
