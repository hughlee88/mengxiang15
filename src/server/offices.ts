import { z } from "zod";
import { assertOfficeCapacity, lockAccountLimits } from "./account-limits";
import { writeAudit } from "./audit";
import { ApiError, forbidden, notFound } from "./errors";
import { getDb, type BrokerOffice, type OfficeI18n, type Tx } from "./db";
import { fromDbLang, toDbLang, type ApiLang } from "@/lib/lang";
import { hasHangul, missingOfficeTranslations, OFFICE_TEXT_KEYS } from "@/lib/translatable";
import { officeI18nOf, officeTextOf } from "./listings/serialize";
import { officeI18nPutSchema } from "./listings/validate";
import { canAccessOffice, type Actor } from "./rbac/ownership";
import { can } from "./rbac/permissions";
import { enqueueTranslation, scheduleTranslationRun } from "./translate/jobs";
import { Prisma } from "./db";
import { BIZ_REG_NO_RE } from "@/lib/business-info";
import { applyPartnerActiveChange, partnerChangeSummary } from "./partner-status";

/** 중개사무소 법정 표시 5항목 */
export const officeSchema = z
  .object({
    name: z.string().trim().max(100),
    addr: z.string().trim().max(200),
    tel: z.string().trim().max(40),
    regNo: z.string().trim().max(60),
    brokerName: z.string().trim().max(40),
  })
  .strict();

/**
 * ADMIN may also start / stop an office (운영 중 / 운영 중지) and set the staff-only tax fields. Brokers edit only the 5
 * legal fields (regNo = 중개사무소 개설등록번호, not the 사업자등록번호).
 *  - bizRegNo: 사업자등록번호 ###-##-##### ("" → null), never shown to customers
 *  - vatType: GENERAL 일반과세자 / SIMPLIFIED 간이과세자 / null — default of brokerVatIncluded on new contract submissions
 */
export const adminOfficeSchema = officeSchema
  .extend({
    active: z.boolean(),
    bizRegNo: z.preprocess(
      (v) => (typeof v === "string" && v.trim() === "" ? null : v),
      z.string().trim().regex(BIZ_REG_NO_RE, "사업자등록번호는 ###-##-##### 형식입니다").nullable(),
    ),
    vatType: z.enum(["GENERAL", "SIMPLIFIED"]).nullable(),
  })
  .strict();

/** staff view (ADMIN, own-office BROKER). bizRegNo / vatType are staff-only: public listing views use officeOf (5 legal fields). */
export function officeView(o: BrokerOffice) {
  return {
    id: o.id, name: o.name, addr: o.addr, tel: o.tel, regNo: o.regNo, brokerName: o.brokerName,
    bizRegNo: o.bizRegNo, vatType: o.vatType, active: o.active, updatedAt: o.updatedAt.toISOString(),
  };
}

export async function listOffices(actor: Actor) {
  const db = getDb();
  if (actor.role === "BROKER") {
    if (!actor.officeId) return [];
    const o = await db.brokerOffice.findUnique({ where: { id: actor.officeId } });
    return o ? [officeView(o)] : [];
  }
  return (await db.brokerOffice.findMany({ orderBy: { createdAt: "asc" } })).map(officeView);
}

export async function getOffice(actor: Actor, id: string) {
  if (!canAccessOffice(actor, id, "read")) throw notFound();
  const o = await getDb().brokerOffice.findUnique({ where: { id } });
  if (!o) throw notFound();
  return officeView(o);
}

export async function createOffice(actor: Actor, body: unknown, ip: string) {
  if (!can(actor.role, "office:manage")) throw forbidden();
  const input = adminOfficeSchema.partial().parse(body);
  const db = getDb();
  const r = await db.$transaction(async (tx) => {
    if (input.active !== false) {
      await lockAccountLimits(tx);
      await assertOfficeCapacity(tx);
    }
    const o = await tx.brokerOffice.create({ data: input });
    await writeAudit(tx, { actor, action: "office.create", targetType: "office", targetId: o.id, after: o, ip });
    return { o, queued: OFFICE_TEXT_KEYS.some((k) => o[k].trim()) ? await enqueueTranslation(tx, "office", o.id) : 0 };
  });
  if (r.queued) scheduleTranslationRun({ targetType: "office", targetId: r.o.id });
  return officeView(r.o);
}

/**
 * ADMIN: any office (+ active, tax fields). Changes apply to every listing's legal office display.
 * BROKER (owner decision 2026-12-13): no direct edit any more — the own office's changes are requested in '내 정보' and
 * applied when ADMIN approves (src/server/partner-changes.ts). Own office → 403 CHANGE_REQUEST_REQUIRED, other → 404.
 */
export async function updateOffice(actor: Actor, id: string, body: unknown, ip: string) {
  if (!can(actor.role, "office:manage")) {
    if (can(actor.role, "office:update_own") && canAccessOffice(actor, id, "write"))
      throw new ApiError(403, "CHANGE_REQUEST_REQUIRED", "사무소 정보는 '내 정보'에서 변경을 요청하면 운영자 승인 후 반영됩니다.");
    throw actor.role === "BROKER" ? notFound() : forbidden();
  }
  const input = adminOfficeSchema.partial().parse(body);
  const db = getDb();
  const before = await db.brokerOffice.findUnique({ where: { id } });
  if (!before) throw notFound();
  const r = await db.$transaction((tx) => applyOfficePatch(tx, actor, before, input, ip));
  if (r.queued) scheduleTranslationRun({ targetType: "office", targetId: id });
  const changed = r.partner.suspended.length + r.partner.restored.length + r.partner.notRestored.length > 0 || before.active !== r.o.active;
  return changed ? { ...officeView(r.o), accountChange: partnerChangeSummary(r.partner) } : officeView(r.o);
}

/**
 * The office update itself (validated patch; capacity check on re-activation; stale translations + machine drafts when
 * the Korean legal text changes; audited office.update; 거래 중단 / 재개 of its accounts). Shared by updateOffice and the
 * approval of a broker's office change request (src/server/partner-changes.ts). The caller schedules the translation
 * run after commit when `queued` > 0.
 */
export async function applyOfficePatch(tx: Tx, actor: Actor, before: BrokerOffice, input: Partial<z.infer<typeof adminOfficeSchema>>, ip: string) {
  const id = before.id;
  if ("active" in input && input.active === true && !before.active) {
    await lockAccountLimits(tx);
    await assertOfficeCapacity(tx, id);
  }
  const o = await tx.brokerOffice.update({ where: { id }, data: input });
  let queued = 0;
  // F4: Korean source changed → reviewed/published translations become stale (stay public) + machine drafts
  if (OFFICE_TEXT_KEYS.some((k) => before[k] !== o[k])) {
    await tx.officeI18n.updateMany({ where: { officeId: id, reviewStatus: { in: ["reviewed", "published"] } }, data: { sourceChangedAt: new Date() } });
    queued = await enqueueTranslation(tx, "office", id);
  }
  await writeAudit(tx, { actor, action: "office.update", targetType: "office", targetId: id, before, after: o, ip });
  // 거래 중단 / 재개: BROKER accounts suspended / restored in the same transaction (src/server/partner-status.ts)
  const partner = await applyPartnerActiveChange(tx, actor, "office", id, before.active, o.active, ip);
  return { o, queued, partner };
}

// ───────────── office translations (name / addr / brokerName) ─────────────

type TransLang = Exclude<ApiLang, "ko">;

function assertTransLang(lang: ApiLang): asserts lang is TransLang {
  if (lang === "ko") throw new ApiError(400, "LANG_NOT_TRANSLATABLE", "한국어는 원문(사무소 정보)을 직접 수정하세요.");
}

function canReadOfficeI18n(actor: Actor, officeId: string) {
  return actor.role === "ADMIN" || actor.role === "INTERPRETER" || (actor.role === "BROKER" && canAccessOffice(actor, officeId, "read"));
}

function officeI18nView(o: BrokerOffice & { i18n: OfficeI18n[] }, lang: TransLang) {
  const raw = officeTextOf(o);
  const row = o.i18n.find((r) => fromDbLang(r.lang) === lang) ?? null;
  return {
    officeId: o.id,
    lang,
    /** Korean official values */
    original: raw,
    /** fields whose original contains Hangul → must be translated before publish */
    needsTranslation: OFFICE_TEXT_KEYS.filter((k) => hasHangul(raw[k])),
    translation: row ? officeI18nOf(row) : null,
  };
}

/** GET /api/offices/:id/i18n/:lang — ADMIN, INTERPRETER, BROKER (own office, read-only) */
export async function getOfficeI18n(actor: Actor, id: string, lang: ApiLang) {
  if (!canReadOfficeI18n(actor, id)) throw notFound();
  assertTransLang(lang);
  const o = await getDb().brokerOffice.findUnique({ where: { id }, include: { i18n: true } });
  if (!o) throw notFound();
  return officeI18nView(o, lang);
}

/** PUT /api/offices/:id/i18n/:lang — ADMIN / INTERPRETER. Publish requires every Hangul field to be translated. */
export async function putOfficeI18n(actor: Actor, id: string, lang: ApiLang, body: unknown, ip: string) {
  if (!can(actor.role, "office:i18n:translate")) throw actor.role === "BROKER" ? forbidden("사무소 번역은 운영자·통역원만 수정할 수 있습니다.") : forbidden();
  assertTransLang(lang);
  const input = officeI18nPutSchema.parse(body);
  const db = getDb();
  const o = await db.brokerOffice.findUnique({ where: { id }, include: { i18n: true } });
  if (!o) throw notFound();
  const dbLang = toDbLang(lang);
  const existing = o.i18n.find((r) => r.lang === dbLang) ?? null;
  const reviewStatus = input.reviewStatus ?? existing?.reviewStatus ?? "draft";
  if (reviewStatus === "published") {
    const missing = missingOfficeTranslations(officeTextOf(o), input);
    if (missing.length)
      throw new ApiError(422, "TRANSLATION_INCOMPLETE", "번역되지 않은 항목이 있어 공개할 수 없습니다: " + missing.map((m) => m.label).join(", "), { lang, missing });
  }
  const changed = !existing || existing.name !== input.name || existing.addr !== input.addr || existing.brokerName !== input.brokerName;
  const data = {
    name: input.name,
    addr: input.addr,
    brokerName: input.brokerName,
    source: input.source ?? (existing?.source === "machine" && !changed ? "machine" : "human"),
    reviewStatus,
    updatedBy: actor.id,
    sourceChangedAt: null,
    machineSuggestion: Prisma.DbNull,
    ...(input.reviewStatus && input.reviewStatus !== "draft" ? { reviewedBy: actor.id, reviewedAt: new Date() } : {}),
  } as const;
  await db.$transaction(async (tx) => {
    const row = await tx.officeI18n.upsert({
      where: { officeId_lang: { officeId: id, lang: dbLang } },
      create: { officeId: id, lang: dbLang, ...data },
      update: data,
    });
    await writeAudit(tx, { actor, action: "office.i18n", targetType: "office", targetId: id, before: existing, after: row, ip });
  });
  return getOfficeI18n(actor, id, lang);
}
