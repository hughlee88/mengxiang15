/**
 * Machine-translation job queue (translation_jobs). Saving Korean source text enqueues one job per target language
 * (zh-CN only — English was removed from the platform) when the `autoTranslate` feature flag is on;
 * `runTranslationJobs()` processes them (called right after the request via `after()`, later also from a worker / cron).
 * Results are drafts only — see plan.ts.
 */
import { after } from "next/server";
import { fromDbLang, toDbLang } from "@/lib/lang";
import { cleanFields, cleanFieldSources, fieldSourcesFor, hasHangul, type OfficeText } from "@/lib/translatable";
import { CONTENT_TYPES, type ContentType } from "@/lib/content-fields";
import { cleanExtra } from "../content/i18n";
import { getDb, Prisma, type Db, type Tx } from "../db";
import type { Lang } from "../db/generated/enums";
import { legalOf } from "../listings/serialize";
import { getTranslator } from "./index";
import { decideMachineWrite, flattenListingSource, flattenOfficeSource, isEmptyListingSource, listingMtSource } from "./plan";
import { MT_TARGET_LANGS, type MtTargetLang, type Translator } from "./types";

export const AUTO_TRANSLATE_FLAG = "autoTranslate";
/** technical retry policy (not a business value) */
export const MT_MAX_ATTEMPTS = 3;
/** a claimed job whose runner died is retried after this long */
export const MT_CLAIM_STALE_MS = 10 * 60 * 1000;

/** content targets use targetId "<SHOP_ITEM|TOUR|TRAVEL_PRODUCT|PARTNER>:<id>" (contentTargetId) */
export type TranslationTarget = "listing" | "office" | "content";

export function contentTargetId(type: ContentType, id: string): string {
  return `${type}:${id}`;
}

export function parseContentTargetId(targetId: string): { type: ContentType; id: string } | null {
  const i = targetId.indexOf(":");
  if (i < 0) return null;
  const type = targetId.slice(0, i) as ContentType;
  return CONTENT_TYPES.includes(type) ? { type, id: targetId.slice(i + 1) } : null;
}
type DbLike = Db | Tx;

export async function isAutoTranslateEnabled(db: DbLike): Promise<boolean> {
  const f = await db.featureFlag.findUnique({ where: { key: AUTO_TRANSLATE_FLAG } });
  return !!f?.enabled;
}

/**
 * Enqueue zh-CN jobs (MT_TARGET_LANGS) for a target (call inside the transaction that saved the Korean source). A job that is
 * pending and not yet claimed already covers the new text, so no duplicate is created. Returns the number enqueued.
 */
export async function enqueueTranslation(db: DbLike, targetType: TranslationTarget, targetId: string): Promise<number> {
  if (!(await isAutoTranslateEnabled(db))) return 0;
  let n = 0;
  for (const lang of MT_TARGET_LANGS) {
    const dbLang = toDbLang(lang);
    const waiting = await db.translationJob.findFirst({ where: { targetType, targetId, lang: dbLang, status: "pending", lockedAt: null }, select: { id: true } });
    if (waiting) continue;
    await db.translationJob.create({ data: { targetType, targetId, lang: dbLang } });
    n++;
  }
  return n;
}

type Scheduler = (task: () => Promise<unknown>) => void;

const defaultScheduler: Scheduler = (task) => {
  const run = () => task().catch((e) => console.error("[translate] background run failed", e));
  try {
    after(run); // inside a request: runs after the response is sent
  } catch {
    void Promise.resolve().then(run); // outside a request scope (scripts)
  }
};
let scheduler: Scheduler = defaultScheduler;

/** Tests: replace the fire-and-forget scheduler (null → default). */
export function setTranslationScheduler(s: Scheduler | null) {
  scheduler = s ?? defaultScheduler;
}

/** Fire-and-forget processing of a target's jobs after the current request (errors are logged, never thrown). */
export function scheduleTranslationRun(filter: { targetType: TranslationTarget; targetId: string }) {
  scheduler(() => runTranslationJobs(filter));
}

export interface RunResult {
  claimed: number;
  done: number;
  failed: number;
  retry: number;
  /** pending jobs for a language that is no longer machine-translated (old "en" jobs) → marked failed, not processed */
  cancelled: number;
  /** set when nothing ran: "flag_off" | "translator_unavailable" */
  skipped?: string;
}

/** error text stored on jobs cancelled because their language is no longer a machine-translation target */
export const MT_LANG_DISABLED_ERROR = "LANG_DISABLED: English machine translation was removed (zh-CN only); job cancelled without translating";

/** DB values of the languages that are still machine-translated */
const MT_TARGET_DB_LANGS: Lang[] = MT_TARGET_LANGS.map((l) => toDbLang(l));

/**
 * Processes pending jobs (oldest first). Each job is claimed atomically (lockedAt + attempts), so several runners
 * can work in parallel. Without an available translator nothing is claimed — jobs wait for a provider.
 */
export async function runTranslationJobs(
  opts: { limit?: number; targetType?: TranslationTarget; targetId?: string; translator?: Translator; db?: Db; now?: Date } = {},
): Promise<RunResult> {
  const db = opts.db ?? getDb();
  const res: RunResult = { claimed: 0, done: 0, failed: 0, retry: 0, cancelled: 0 };
  if (!(await isAutoTranslateEnabled(db))) return { ...res, skipped: "flag_off" };
  // Jobs queued before English was removed (lang=en) must never reach a paid provider: close them as failed with a
  // clear reason (no translator call, no attempt consumed). Done even when no translator is configured.
  const cancelled = await db.translationJob.updateMany({
    where: {
      status: "pending",
      lang: { notIn: MT_TARGET_DB_LANGS },
      ...(opts.targetType ? { targetType: opts.targetType } : {}),
      ...(opts.targetId ? { targetId: opts.targetId } : {}),
    },
    data: { status: "failed", lockedAt: null, error: MT_LANG_DISABLED_ERROR },
  });
  res.cancelled = cancelled.count;
  const translator = opts.translator ?? getTranslator();
  if (!translator.available) return { ...res, skipped: "translator_unavailable" };
  const now = opts.now ?? new Date();
  const jobs = await db.translationJob.findMany({
    where: {
      status: "pending",
      lang: { in: MT_TARGET_DB_LANGS },
      OR: [{ lockedAt: null }, { lockedAt: { lt: new Date(now.getTime() - MT_CLAIM_STALE_MS) } }],
      ...(opts.targetType ? { targetType: opts.targetType } : {}),
      ...(opts.targetId ? { targetId: opts.targetId } : {}),
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: Math.min(Math.max(opts.limit ?? 20, 1), 200),
  });
  for (const job of jobs) {
    const claim = await db.translationJob.updateMany({
      where: { id: job.id, status: "pending", lockedAt: job.lockedAt },
      data: { lockedAt: new Date(), attempts: { increment: 1 } },
    });
    if (claim.count !== 1) continue;
    res.claimed++;
    const lang = fromDbLang(job.lang);
    if (!isMtTargetLang(lang)) {
      // defensive: a non-target job inserted between the cancel above and this claim
      await db.translationJob.update({ where: { id: job.id }, data: { status: "failed", lockedAt: null, error: MT_LANG_DISABLED_ERROR } });
      res.cancelled++;
      continue;
    }
    try {
      if (job.targetType === "listing") await translateListing(db, job.targetId, lang, job.lang, translator);
      else if (job.targetType === "content") await translateContent(db, job.targetId, lang, job.lang, translator);
      else await translateOffice(db, job.targetId, lang, job.lang, translator);
      await db.translationJob.update({ where: { id: job.id }, data: { status: "done", lockedAt: null, error: null, provider: translator.name, doneAt: new Date() } });
      res.done++;
    } catch (e) {
      const missing = e instanceof TargetMissing;
      const attempts = job.attempts + 1;
      const final = missing || attempts >= MT_MAX_ATTEMPTS;
      await db.translationJob.update({
        where: { id: job.id },
        data: { status: final ? "failed" : "pending", lockedAt: null, error: (e instanceof Error ? e.message : String(e)).slice(0, 500), provider: translator.name },
      });
      if (final) res.failed++;
      else res.retry++;
      if (!missing) console.error("[translate] job failed", job.id, e);
    }
  }
  return res;
}

function isMtTargetLang(l: string): l is MtTargetLang {
  return (MT_TARGET_LANGS as readonly string[]).includes(l);
}

class TargetMissing extends Error {
  constructor(what: string) {
    super(`TARGET_NOT_FOUND: ${what}`);
  }
}

async function translateListing(db: Db, listingId: string, lang: MtTargetLang, dbLang: Lang, translator: Translator) {
  const l = await db.listing.findUnique({ where: { id: listingId }, include: { i18n: true } });
  if (!l) throw new TargetMissing(`listing ${listingId}`);
  const ko = l.i18n.find((r) => r.lang === "ko") ?? null;
  const textSource = { sec: l.sec, ptype: l.ptype, legal: legalOf(l), est: (l.est as Record<string, unknown> | null) ?? {} };
  const src = listingMtSource(ko, textSource);
  if (isEmptyListingSource(src)) return;
  const flat = flattenListingSource(src);
  const out = flat.rebuild(await translator.translate({ texts: flat.texts, from: "ko", to: lang }));
  const now = new Date();
  await db.$transaction(async (tx) => {
    const existing = await tx.listingI18n.findUnique({ where: { listingId_lang: { listingId, lang: dbLang } } });
    const decision = decideMachineWrite(existing);
    if (decision === "suggest") {
      const suggestion = { title: out.title, desc: out.desc, tags: out.tags, fields: out.fields, provider: translator.name, createdAt: now.toISOString() };
      const stale = (existing!.reviewStatus === "reviewed" || existing!.reviewStatus === "published") && existing!.sourceChangedAt === null;
      await tx.listingI18n.update({
        where: { id: existing!.id },
        data: { machineSuggestion: suggestion as Prisma.InputJsonValue, ...(stale ? { sourceChangedAt: now } : {}) },
      });
      return;
    }
    // keep translations of keys the machine did not produce (e.g. values without Hangul typed by a human earlier)
    const fields = { ...cleanFields(existing?.fields), ...out.fields };
    // per-field sources: machine fields were made from the Korean values read at the start of this job
    const fieldSources = { ...cleanFieldSources(existing?.fieldSources), ...fieldSourcesFor(textSource, Object.keys(out.fields)) };
    const data = {
      title: out.title, desc: out.desc, tags: out.tags, fields, fieldSources, source: "machine" as const, reviewStatus: "draft" as const,
      reviewedBy: null, reviewedAt: null, sourceChangedAt: null, machineSuggestion: Prisma.DbNull, updatedBy: null,
    };
    if (decision === "create") await tx.listingI18n.create({ data: { listingId, lang: dbLang, ...data } });
    else await tx.listingI18n.update({ where: { id: existing!.id }, data });
  });
}

/** content_i18n: ko original (title, desc, tags, extra) → zh-CN draft (or machineSuggestion). Hangul-free extra values are copied. */
async function translateContent(db: Db, targetId: string, lang: MtTargetLang, dbLang: Lang, translator: Translator) {
  const t = parseContentTargetId(targetId);
  if (!t) throw new TargetMissing(`content ${targetId}`);
  const ko = await db.contentI18n.findUnique({ where: { ownerType_ownerId_lang: { ownerType: t.type, ownerId: t.id, lang: "ko" } } });
  if (!ko) throw new TargetMissing(`content ${targetId} (no Korean original)`);
  const koExtra = cleanExtra(t.type, ko.extra);
  const hangul = Object.fromEntries(Object.entries(koExtra).filter(([, v]) => hasHangul(v)));
  const src = { title: ko.title, desc: ko.desc, tags: ko.tags.filter((x) => x.trim()), fields: hangul };
  if (isEmptyListingSource(src) && !Object.keys(koExtra).length) return;
  const flat = flattenListingSource(src);
  const out = flat.rebuild(flat.texts.length ? await translator.translate({ texts: flat.texts, from: "ko", to: lang }) : []);
  const extra = { ...koExtra, ...out.fields };
  const now = new Date();
  await db.$transaction(async (tx) => {
    const existing = await tx.contentI18n.findUnique({ where: { ownerType_ownerId_lang: { ownerType: t.type, ownerId: t.id, lang: dbLang } } });
    const decision = decideMachineWrite(existing);
    if (decision === "suggest") {
      const stale = (existing!.reviewStatus === "reviewed" || existing!.reviewStatus === "published") && existing!.sourceChangedAt === null;
      await tx.contentI18n.update({
        where: { id: existing!.id },
        data: { machineSuggestion: { title: out.title, desc: out.desc, tags: out.tags, extra, provider: translator.name, createdAt: now.toISOString() }, ...(stale ? { sourceChangedAt: now } : {}) },
      });
      return;
    }
    const data = {
      title: out.title, desc: out.desc, tags: out.tags, extra, source: "machine" as const, reviewStatus: "draft" as const,
      reviewedBy: null, reviewedAt: null, sourceChangedAt: null, machineSuggestion: Prisma.DbNull, updatedBy: null,
    };
    if (decision === "create") await tx.contentI18n.create({ data: { ownerType: t.type, ownerId: t.id, lang: dbLang, ...data } });
    else await tx.contentI18n.update({ where: { id: existing!.id }, data });
  });
}

async function translateOffice(db: Db, officeId: string, lang: MtTargetLang, dbLang: Lang, translator: Translator) {
  const o = await db.brokerOffice.findUnique({ where: { id: officeId } });
  if (!o) throw new TargetMissing(`office ${officeId}`);
  const raw: OfficeText = { name: o.name, addr: o.addr, brokerName: o.brokerName };
  const flat = flattenOfficeSource(raw);
  if (flat.empty) return;
  const out = flat.rebuild(flat.texts.length ? await translator.translate({ texts: flat.texts, from: "ko", to: lang }) : []);
  const now = new Date();
  await db.$transaction(async (tx) => {
    const existing = await tx.officeI18n.findUnique({ where: { officeId_lang: { officeId, lang: dbLang } } });
    const decision = decideMachineWrite(existing);
    if (decision === "suggest") {
      const stale = (existing!.reviewStatus === "reviewed" || existing!.reviewStatus === "published") && existing!.sourceChangedAt === null;
      await tx.officeI18n.update({
        where: { id: existing!.id },
        data: { machineSuggestion: { ...out, provider: translator.name, createdAt: now.toISOString() }, ...(stale ? { sourceChangedAt: now } : {}) },
      });
      return;
    }
    const data = {
      ...out, source: "machine" as const, reviewStatus: "draft" as const, reviewedBy: null, reviewedAt: null, sourceChangedAt: null,
      machineSuggestion: Prisma.DbNull, updatedBy: null,
    };
    if (decision === "create") await tx.officeI18n.create({ data: { officeId, lang: dbLang, ...data } });
    else await tx.officeI18n.update({ where: { id: existing!.id }, data });
  });
}

/** Staff view of the queue for one target (UI: "번역 초안 생성 중…"). */
export async function translationJobStatus(db: DbLike, targetType: TranslationTarget, targetId: string) {
  const rows = await db.translationJob.findMany({ where: { targetType, targetId }, orderBy: { createdAt: "desc" }, take: 10 });
  const latest: Partial<Record<MtTargetLang, { status: string; error: string | null; at: string }>> = {};
  for (const r of rows) {
    const l = fromDbLang(r.lang);
    if (!isMtTargetLang(l)) continue; // old en jobs are not shown
    if (!latest[l]) latest[l] = { status: r.status, error: r.error, at: (r.doneAt ?? r.createdAt).toISOString() };
  }
  return latest;
}
