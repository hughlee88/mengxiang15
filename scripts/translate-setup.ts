/**
 * 자동 번역 켜기 + 밀린 번역 채우기 (Actions → Translator setup → deploy.sh translator-setup).
 *
 *   image: node dist/translate-setup.js
 *
 * 1. Checks the translator (TRANSLATOR=claude + ANTHROPIC_API_KEY) and makes one tiny test call.
 * 2. Turns the `autoTranslate` feature flag on.
 * 3. Enqueues zh-CN jobs for every listing / office / content item whose Korean text has no zh-CN translation yet
 *    (rows that already have text are left alone). English is no longer machine-translated: old pending en jobs are
 *    closed as failed (LANG_DISABLED) by runTranslationJobs, without calling the provider.
 * 4. Runs the queue once and prints counts only (no texts, no names) — the worker finishes the rest.
 */
import { getDb } from "@/server/db";
import { contentTargetId, enqueueTranslation, runTranslationJobs, AUTO_TRANSLATE_FLAG } from "@/server/translate/jobs";
import { getTranslator, translatorState } from "@/server/translate";
import { CONTENT_TYPES, type ContentType } from "@/lib/content-fields";

type Row = { lang: string; title?: string; desc?: string; name?: string };
const empty = (r: Row | undefined) => !r || !((r.title ?? r.name ?? "").trim() || (r.desc ?? "").trim());
const needs = (rows: Row[]) => {
  const ko = rows.find((r) => r.lang === "ko");
  if (empty(ko)) return false;
  return empty(rows.find((r) => r.lang === "zh_CN"));
};

async function main(): Promise<number> {
  const state = translatorState();
  if (state !== "claude") {
    console.error(`번역기 상태: ${state} — TRANSLATOR=claude 와 ANTHROPIC_API_KEY 가 필요합니다.`);
    return 2;
  }
  const t = getTranslator();
  try {
    const [zh] = await t.translate({ texts: ["보증금"], from: "ko", to: "zh-CN" });
    console.log(`번역 시험: 보증금 → ${zh}`);
  } catch (e) {
    console.error("번역 시험 실패:", e instanceof Error ? e.message : String(e));
    return 3;
  }

  const db = getDb();
  try {
    await db.featureFlag.upsert({
      where: { key: AUTO_TRANSLATE_FLAG },
      update: { enabled: true },
      create: { key: AUTO_TRANSLATE_FLAG, enabled: true, description: "W3 자동 번역" },
    });
    console.log("기능 플래그 autoTranslate: 켜짐");

    let queued = 0;
    const listings = await db.listingI18n.findMany({ select: { listingId: true, lang: true, title: true, desc: true } });
    const byListing = new Map<string, Row[]>();
    for (const r of listings) byListing.set(r.listingId, [...(byListing.get(r.listingId) ?? []), r]);
    for (const [id, rows] of byListing) if (needs(rows)) queued += await enqueueTranslation(db, "listing", id);

    const offices = await db.officeI18n.findMany({ select: { officeId: true, lang: true, name: true } });
    const byOffice = new Map<string, Row[]>();
    for (const r of offices) byOffice.set(r.officeId, [...(byOffice.get(r.officeId) ?? []), r]);
    for (const [id, rows] of byOffice) if (needs(rows)) queued += await enqueueTranslation(db, "office", id);

    const contents = await db.contentI18n.findMany({
      where: { ownerType: { in: [...CONTENT_TYPES] } },
      select: { ownerType: true, ownerId: true, lang: true, title: true, desc: true },
    });
    const byContent = new Map<string, Row[]>();
    for (const r of contents) {
      const k = contentTargetId(r.ownerType as ContentType, r.ownerId);
      byContent.set(k, [...(byContent.get(k) ?? []), r]);
    }
    for (const [k, rows] of byContent) if (needs(rows)) queued += await enqueueTranslation(db, "content", k);
    console.log(`번역 작업 추가 (중국어): ${queued}건`);

    const r = await runTranslationJobs({ db, limit: 50 });
    console.log(`이번 실행: 완료 ${r.done} · 재시도 대기 ${r.retry} · 실패 ${r.failed}${r.cancelled ? ` · 영어 작업 취소 ${r.cancelled}` : ""}${r.skipped ? ` · 건너뜀(${r.skipped})` : ""}`);
    const pending = await db.translationJob.count({ where: { status: "pending" } });
    console.log(`남은 대기 작업: ${pending}건 (worker 가 이어서 처리)`);
    return r.failed ? 1 : 0;
  } finally {
    await db.$disconnect().catch(() => {});
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  },
);
