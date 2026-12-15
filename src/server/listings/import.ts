/**
 * 이전 자료 불러오기 (2026-12-04 owner request): fill a DRAFT listing from an earlier listing of the same unit
 * (scope "unit") or of another unit of the same building (scope "building") instead of re-uploading.
 *
 * Owner decisions: sources of ALL broker offices may be used if they were approved at least once (first_approved_at);
 * the target office's own listings always. Reviewed / published translations are reused as-is where the Korean text
 * is identical; only changed Korean text needs re-translation (per-field: listing_i18n.field_sources).
 *
 *  media        new media rows pointing at the SAME stored objects (no file copy, no re-transcode); ready & unflagged
 *               rows only; category limits enforced (extras skipped and reported). Building scope: building-common
 *               categories by default; interior ones only with parts.interiorMedia, flagged `sibling_unit` (hidden from
 *               customers until ADMIN confirms); defect photos never. Deletion is reference-counted (media/refs.ts).
 *  legalFixed   unit: UNIT_FIXED_LEGAL_KEYS (+ est); building: BUILDING_FIXED_LEGAL_KEYS (+ legalExtra, est location keys).
 *               Deal terms (deposit, rent, …) are never copied. → broker must confirm (legalConfirmedAt) before submit.
 *  terms        rental terms. text: Korean title / desc / tags. translations: zh-CN rows (see planTranslationCopy;
 *               legacy en rows are not copied — English was removed).
 *               A published row stays published only if the TARGET's publish gate passes (incl. the target office's
 *               published office translation); otherwise it is imported as "reviewed" (report.officeTranslationMissing).
 *
 * Every import sets importReview = REQUIRED: ADMIN reviews (and may edit) the imported data and completes the review
 * before the listing can be approved.
 */
import { syncGeocode } from "../geo/sync";
import { randomBytes } from "node:crypto";
import {
  BUILDING_COMMON_MEDIA, BUILDING_EST_KEYS, BUILDING_FIXED_LEGAL_KEYS, estFieldsFor, LEGAL_FIELDS, MEDIA_CATEGORIES, mediaCategoriesFor,
  NEVER_FROM_OTHER_UNIT_MEDIA, SIBLING_UNIT_FLAG, UNIT_FIXED_LEGAL_KEYS, VARIABLE_LEGAL_KEYS, type LegalKey, type MediaCategory,
} from "@/lib/listing-fields";
import {
  cleanFields, cleanFieldSources, missingFieldTranslations, missingOfficeTranslations, snapshotsDiffer, staleFieldTranslations, textSourceSnapshot,
  type MissingTranslation,
} from "@/lib/translatable";
import { writeAudit } from "../audit";
import { ApiError, forbidden, notFound } from "../errors";
import { getDb, Prisma, type Listing, type ListingI18n, type Tx } from "../db";
import { assertListingAccess, type Actor } from "../rbac/ownership";
import { can } from "../rbac/permissions";
import { isImportableSource } from "../properties/service";
import { enqueueTranslation, scheduleTranslationRun } from "../translate/jobs";
import { legalOf, officeTextOf, publishedOfficeText, translationMissingFor } from "./serialize";
import { importFromSchema, type ImportParts } from "./validate";

export type ImportScope = "unit" | "building";

type Part = "media" | "legalFixed" | "terms" | "text" | "translations";

const TERMS_COLUMNS = ["minMonths", "maxPeople", "extraOk", "extraFee", "penalty"] as const;

export function textSourceOfListing(l: Listing) {
  return { sec: l.sec, ptype: l.ptype, legal: legalOf(l), est: (l.est as Record<string, unknown> | null) ?? {} };
}

/** Legal keys an import copies (pure; land targets never receive ★ building-only items). */
export function legalKeysToCopy(scope: ImportScope, extra: readonly ("floor" | "direction")[], targetPtype: string | null): LegalKey[] {
  const keys: LegalKey[] = scope === "unit" ? [...UNIT_FIXED_LEGAL_KEYS] : [...BUILDING_FIXED_LEGAL_KEYS, ...extra];
  return keys.filter((k) => targetPtype !== "land" || !LEGAL_FIELDS.find((f) => f.key === k)?.buildingOnly);
}

export interface MediaPlanInput {
  id: string;
  /** db enum (also has content categories) */
  category: string;
  kind: "photo" | "video";
  processStatus: string;
  flag: string | null;
}
export type MediaSkipReason = "NOT_READY" | "FLAGGED" | "CATEGORY_NOT_ALLOWED" | "NOT_IN_SCOPE" | "DEFECTS_OTHER_UNIT" | "CATEGORY_FULL" | "WRONG_KIND";

/**
 * Which source media rows to copy (pure). `existing` = rows per category already on the target.
 * Returns copies (with the flag to set) and skipped rows with a reason.
 */
export function planMediaCopy(
  source: readonly MediaPlanInput[],
  target: { sec: "rent" | "estate"; ptype: "apt" | "house" | "officetel" | "shop" | "accommodation" | "land" | null },
  existing: Partial<Record<string, number>>,
  scope: ImportScope,
  interiorMedia: boolean,
): { copy: { id: string; flag: string | null }[]; skipped: { id: string; category: string; reason: MediaSkipReason }[] } {
  const allowed: readonly string[] = mediaCategoriesFor(target);
  const count: Partial<Record<string, number>> = { ...existing };
  const copy: { id: string; flag: string | null }[] = [];
  const skipped: { id: string; category: string; reason: MediaSkipReason }[] = [];
  for (const m0 of source) {
    const skip = (reason: MediaSkipReason) => skipped.push({ id: m0.id, category: m0.category, reason });
    if (!(m0.category in MEDIA_CATEGORIES) || !allowed.includes(m0.category)) {
      skip("CATEGORY_NOT_ALLOWED");
      continue;
    }
    const m = { ...m0, category: m0.category as MediaCategory };
    if (m.processStatus !== "ready") {
      skip("NOT_READY");
      continue;
    }
    if (m.flag) {
      skip("FLAGGED");
      continue;
    }
    if (MEDIA_CATEGORIES[m.category].kind !== m.kind) {
      skip("WRONG_KIND");
      continue;
    }
    let flag: string | null = null;
    if (scope === "building") {
      if (NEVER_FROM_OTHER_UNIT_MEDIA.includes(m.category)) {
        skip("DEFECTS_OTHER_UNIT");
        continue;
      }
      if (!BUILDING_COMMON_MEDIA.includes(m.category)) {
        if (!interiorMedia) {
          skip("NOT_IN_SCOPE");
          continue;
        }
        flag = SIBLING_UNIT_FLAG;
      }
    }
    const n = count[m.category] ?? 0;
    if (n >= MEDIA_CATEGORIES[m.category].max) {
      skip("CATEGORY_FULL");
      continue;
    }
    count[m.category] = n + 1;
    copy.push({ id: m.id, flag });
  }
  return { copy, skipped };
}

type TextSource = ReturnType<typeof textSourceOfListing>;
type KoText = { title: string; desc: string; tags: string[] } | null;

const sameKo = (a: KoText, b: KoText) => (a?.title ?? "") === (b?.title ?? "") && (a?.desc ?? "") === (b?.desc ?? "") && (a?.tags ?? []).join("\u0000") === (b?.tags ?? []).join("\u0000");

export interface TranslationCopyResult {
  lang: "zh-CN";
  sourceStatus: string;
  reviewStatus: "draft" | "reviewed" | "published";
  /** reviewed / published status reused unchanged */
  kept: boolean;
  /** Korean title / desc / tags differ from what the translation was made of → back to draft */
  textChanged: boolean;
  /** fields whose Korean value differs → must be re-translated (TRANSLATION_INCOMPLETE until then) */
  staleFields: string[];
  /** fields needing a translation that the source row lacks */
  missingFields: string[];
  /**
   * target office fields ("office.name", …) without a published office translation in this language → a published
   * source row is imported as "reviewed" only (same rule as PUT …/i18n/:lang publish → 422 TRANSLATION_INCOMPLETE)
   */
  officeTranslationMissing: string[];
}

/**
 * How one zh-CN row is reused (pure). The row keeps its review status only when the target's Korean text and
 * every Korean value it translates are identical to what it was made from; otherwise it is downgraded (draft when the
 * Korean title/desc/tags differ, else published → reviewed) and flagged stale. Field translations are kept with their
 * recorded source so the per-field check requires re-translation of exactly the changed fields.
 * A row that would stay "published" is demoted to "reviewed" when the publish gate would reject it for other reasons:
 * `officeMissing` (the TARGET office's missing published office translations for this language — the source listing's
 * office may differ) or an empty title. The translation itself is kept (no re-translation needed); it is published
 * through the normal PUT once the office translation exists.
 */
export function planTranslationCopy(
  row: Pick<ListingI18n, "lang" | "title" | "desc" | "tags" | "fields" | "fieldSources" | "reviewStatus" | "sourceChangedAt">,
  source: { ko: KoText; text: TextSource },
  target: { ko: KoText; text: TextSource },
  officeMissing: readonly Pick<MissingTranslation, "key">[] = [],
) {
  const srcSnap = textSourceSnapshot(source.text);
  const tgtSnap = textSourceSnapshot(target.text);
  const recorded = cleanFieldSources(row.fieldSources);
  const fields: Record<string, string> = {};
  const fieldSources: Record<string, string> = {};
  for (const [k, v] of Object.entries(cleanFields(row.fields))) {
    if (tgtSnap[k] === undefined) continue; // the target has no such value — translation not needed
    fields[k] = v;
    const from = recorded[k] ?? srcSnap[k];
    if (from !== undefined) fieldSources[k] = from;
  }
  const stale = staleFieldTranslations(target.text, fields, fieldSources).map((x) => x.key);
  const missing = missingFieldTranslations(target.text, fields).map((x) => x.key);
  const textChanged = !sameKo(source.ko, target.ko);
  const reviewedLike = row.reviewStatus === "reviewed" || row.reviewStatus === "published";
  const kept = reviewedLike && !textChanged && !stale.length && !missing.length && row.sourceChangedAt === null;
  let reviewStatus: "draft" | "reviewed" | "published" = kept ? row.reviewStatus : textChanged ? "draft" : row.reviewStatus === "published" ? "reviewed" : row.reviewStatus;
  const officeTranslationMissing = officeMissing.map((m) => m.key);
  if (reviewStatus === "published" && (officeTranslationMissing.length || !row.title.trim())) reviewStatus = "reviewed";
  return {
    data: { title: row.title, desc: row.desc, tags: row.tags, fields, fieldSources, reviewStatus },
    kept,
    textChanged,
    staleFields: stale,
    missingFields: missing,
    officeTranslationMissing: row.reviewStatus === "published" ? officeTranslationMissing : [],
    /** mark the row stale (needs a translator's look) */
    markStale: reviewedLike && !kept,
  };
}

/**
 * Listing + office (+ i18n), i18n, property, media. Loaded with one query per relation, one after another: this runs
 * inside an interactive transaction, and a multi-relation `include` makes Prisma send the relation queries at the same
 * time on the transaction's single pg client (pg DeprecationWarning "client.query() when the client is already
 * executing a query").
 */
async function loadForImport(db: Tx | ReturnType<typeof getDb>, id: string) {
  const l = await db.listing.findUnique({ where: { id } });
  if (!l) return null;
  const office = await db.brokerOffice.findUniqueOrThrow({ where: { id: l.officeId } });
  const officeI18n = await db.officeI18n.findMany({ where: { officeId: office.id } });
  const i18n = await db.listingI18n.findMany({ where: { listingId: id } });
  const property = l.propertyId ? await db.property.findUnique({ where: { id: l.propertyId } }) : null;
  const media = await db.media.findMany({ where: { listingId: id }, orderBy: [{ category: "asc" }, { sort: "asc" }] });
  return { ...l, office: { ...office, i18n: officeI18n }, i18n, property, media };
}

/** POST /api/listings/:id/import-from {sourceListingId, parts} */
export async function importFromListing(actor: Actor, targetId: string, body: unknown, ip: string) {
  if (!can(actor.role, "listing:import")) throw forbidden();
  const input = importFromSchema.parse(body);
  const parts: ImportParts = input.parts;
  const db = getDb();
  const target0 = await loadForImport(db, targetId);
  assertListingAccess(actor, target0, "write");
  if (target0!.status !== "draft") throw new ApiError(409, "IMPORT_TARGET_NOT_DRAFT", "작성 중(draft) 매물에만 이전 자료를 불러올 수 있습니다.");
  if (!target0!.propertyId || !target0!.property) throw new ApiError(409, "PROPERTY_REQUIRED", "먼저 호실(주소·건물명·호)을 지정하세요.");
  if (input.sourceListingId === targetId) throw new ApiError(400, "IMPORT_SAME_LISTING", "같은 매물에서는 불러올 수 없습니다.");
  const source0 = await loadForImport(db, input.sourceListingId);
  // not importable = not visible (another office's never-approved draft): 404, not 403, so its id is not confirmed
  if (!source0 || !isImportableSource(source0, target0!.officeId) || !source0.property) throw notFound("불러올 매물을 찾을 수 없습니다.");
  let scope: ImportScope;
  if (source0.propertyId === target0!.propertyId) scope = "unit";
  else if (source0.property.buildingKey === target0!.property.buildingKey) scope = "building";
  else throw new ApiError(409, "SOURCE_NOT_SAME_PROPERTY", "같은 호실 또는 같은 건물의 매물에서만 불러올 수 있습니다.");

  const now = new Date();
  const result = await db.$transaction(
    async (tx) => {
      // serialize imports into the target; keep the source's media rows alive while they are referenced (see media/refs.ts)
      await tx.$queryRaw`SELECT id FROM listings WHERE id = ${targetId} FOR UPDATE`;
      const target = (await loadForImport(tx, targetId))!;
      if (target.status !== "draft") throw new ApiError(409, "IMPORT_TARGET_NOT_DRAFT", "작성 중(draft) 매물에만 이전 자료를 불러올 수 있습니다.");
      const source = (await loadForImport(tx, source0.id))!;
      const lockedIds = new Set(
        source.media.length ? (await tx.$queryRaw<{ id: string }[]>`SELECT id FROM media WHERE id IN (${Prisma.join(source.media.map((m) => m.id))}) FOR SHARE`).map((r) => r.id) : [],
      );
      const before = { ...target, media: target.media.map((m) => m.id) };
      const data: Prisma.ListingUncheckedUpdateInput = {};
      const report: Record<string, unknown> = { scope, sourceListingId: source.id, sourceListingNo: source.listingNo };
      const imported: Part[] = [];

      // ── legal (+ est)
      if (parts.legalFixed) {
        const keys = legalKeysToCopy(scope, scope === "building" ? parts.legalExtra : [], target.ptype);
        const s = source as unknown as Record<string, unknown>;
        for (const k of keys) (data as Record<string, unknown>)[k] = s[k];
        const estKeys: string[] = [];
        if (target.sec === "estate" && source.est && typeof source.est === "object") {
          const defs = estFieldsFor(target);
          const merged: Record<string, string | number> = { ...((target.est as Record<string, string | number>) ?? {}) };
          for (const [k, v] of Object.entries(source.est as Record<string, string | number>)) {
            if (!defs.some((d) => d.key === k) || (scope === "building" && !BUILDING_EST_KEYS.includes(k))) continue;
            merged[k] = v;
            estKeys.push(k);
          }
          if (estKeys.length) data.est = merged;
        }
        // 지도 좌표 (same unit / building → same point): filled only when the target has none yet. Its source ("manual" /
        // "geocoded" + the address hash) comes along, so a geocoded point is re-checked against the target's 소재지 below.
        const copyLocation = source.lat !== null && source.lng !== null && target.lat === null;
        if (copyLocation)
          Object.assign(data, {
            lat: source.lat, lng: source.lng, coordsSource: source.coordsSource ?? "manual", geocodeTriedAt: source.geocodeTriedAt, geocodeAddrHash: source.geocodeAddrHash,
          });
        Object.assign(data, { legalImportedAt: now, legalConfirmedAt: null });
        report.legal = { copied: keys, est: estKeys, location: copyLocation, needsBrokerConfirmation: true };
        imported.push("legalFixed");
      }
      // ── terms
      if (parts.terms) {
        for (const k of TERMS_COLUMNS) (data as Record<string, unknown>)[k] = source[k];
        report.terms = { copied: [...TERMS_COLUMNS] };
        imported.push("terms");
      }
      // ── Korean text
      const srcKo = source.i18n.find((r) => r.lang === "ko") ?? null;
      let tgtKo: KoText = target.i18n.find((r) => r.lang === "ko") ?? null;
      if (parts.text) {
        const ko = { title: srcKo?.title ?? "", desc: srcKo?.desc ?? "", tags: srcKo?.tags ?? [] };
        await tx.listingI18n.upsert({
          where: { listingId_lang: { listingId: targetId, lang: "ko" } },
          create: { listingId: targetId, lang: "ko", ...ko, source: "original", reviewStatus: "draft", updatedBy: actor.id },
          update: { ...ko, updatedBy: actor.id },
        });
        tgtKo = ko;
        report.text = { copied: true };
        imported.push("text");
      }
      // ── apply listing columns
      data.importedFromId = source.id;
      data.importedAt = now;
      data.importedBy = actor.id;
      data.importScope = scope;
      data.importReview = "REQUIRED";
      data.importReviewNote = null;
      data.updatedBy = actor.id;
      const updated = await tx.listing.update({ where: { id: targetId }, data });

      // ── media
      if (parts.media) {
        const existing: Partial<Record<string, number>> = {};
        for (const m of target.media) existing[m.category] = (existing[m.category] ?? 0) + 1;
        const alive = source.media.filter((m) => lockedIds.has(m.id));
        const plan = planMediaCopy(alive, target, existing, scope, parts.interiorMedia);
        const lastSort: Partial<Record<string, number>> = {};
        for (const m of target.media) lastSort[m.category] = Math.max(lastSort[m.category] ?? -1, m.sort);
        const created: { id: string; sourceMediaId: string; category: string; flag: string | null }[] = [];
        for (const c of plan.copy) {
          const m = alive.find((x) => x.id === c.id)!;
          const id = "m" + randomBytes(10).toString("hex");
          const sort = (lastSort[m.category] = (lastSort[m.category] ?? -1) + 1);
          await tx.media.create({
            data: {
              id, listingId: targetId, ownerType: "LISTING", ownerId: targetId, category: m.category, kind: m.kind,
              storageKey: m.storageKey, thumbKey: m.thumbKey, mime: m.mime, sizeBytes: m.sizeBytes, durationSec: m.durationSec,
              width: m.width, height: m.height, processStatus: "ready", flag: c.flag, defectLevel: m.defectLevel,
              noteZh: m.noteZh, noteKo: m.noteKo, noteEn: m.noteEn, isReference: m.isReference, sort, uploadedBy: actor.id,
            },
          });
          created.push({ id, sourceMediaId: m.id, category: m.category, flag: c.flag });
        }
        const vanished = source.media.filter((m) => !lockedIds.has(m.id)).map((m) => ({ id: m.id, category: m.category, reason: "DELETED" }));
        report.media = { copied: created, skipped: [...plan.skipped, ...vanished], siblingPending: created.filter((x) => x.flag === SIBLING_UNIT_FLAG).length };
        imported.push("media");
      }

      // ── translations (after legal / text so the comparison sees the target's final Korean values)
      const translations: TranslationCopyResult[] = [];
      if (parts.translations) {
        for (const row of source.i18n) {
          if (row.lang !== "zh_CN") continue; // ko is the Korean text part; legacy en rows are not copied
          const lang = "zh-CN" as const;
          // the TARGET office's published office translation decides (the source may belong to another office)
          const officeMissing = missingOfficeTranslations(officeTextOf(target.office), publishedOfficeText(target.office, lang));
          const plan = planTranslationCopy(row, { ko: srcKo, text: textSourceOfListing(source) }, { ko: tgtKo, text: textSourceOfListing(updated) }, officeMissing);
          // safety net: never create a published row the normal publish gate (PUT …/i18n/:lang) would reject
          if (plan.data.reviewStatus === "published" && translationMissingFor({ ...updated, office: target.office }, lang, plan.data.fields, plan.data.fieldSources).length)
            plan.data.reviewStatus = "reviewed";
          const keep = plan.kept;
          const rowData = {
            ...plan.data,
            fieldSources: plan.data.fieldSources as Prisma.InputJsonValue,
            source: row.source,
            reviewedBy: keep ? row.reviewedBy : null,
            reviewedAt: keep ? row.reviewedAt : null,
            sourceChangedAt: plan.markStale ? now : null,
            machineSuggestion: Prisma.DbNull,
            updatedBy: actor.id,
          };
          await tx.listingI18n.upsert({
            where: { listingId_lang: { listingId: targetId, lang: row.lang } },
            create: { listingId: targetId, lang: row.lang, ...rowData },
            update: rowData,
          });
          translations.push({
            lang, sourceStatus: row.reviewStatus, reviewStatus: plan.data.reviewStatus, kept: keep,
            textChanged: plan.textChanged, staleFields: plan.staleFields, missingFields: plan.missingFields,
            officeTranslationMissing: plan.officeTranslationMissing,
          });
        }
        report.translations = translations;
        /** languages whose published source translation was imported as "reviewed" for want of a published office translation */
        report.officeTranslationMissing = translations.filter((t) => t.officeTranslationMissing.length).map((t) => ({ lang: t.lang, fields: t.officeTranslationMissing }));
        imported.push("translations");
      }

      const importedParts = { ...parts, legalExtra: scope === "building" ? parts.legalExtra : [], interiorMedia: scope === "building" && parts.interiorMedia };
      await tx.listing.update({ where: { id: targetId }, data: { importedParts } });
      report.parts = importedParts;
      report.importReview = "REQUIRED";
      await writeAudit(tx, { actor, action: "listing.import", targetType: "listing", targetId, before, after: report, ip });
      if (source.officeId !== target.officeId)
        await writeAudit(tx, { actor, action: "listing.import.source", targetType: "listing", targetId: source.id, after: { into: targetId, intoListingNo: target.listingNo, scope }, ip });

      // machine drafts for the new Korean values, unless every reused translation was kept as is
      const koChanged = parts.text && !sameKo(target.i18n.find((r) => r.lang === "ko") ?? null, tgtKo);
      const srcChanged = snapshotsDiffer(textSourceSnapshot(textSourceOfListing(target)), textSourceSnapshot(textSourceOfListing(updated)));
      const allKept = parts.translations && translations.length > 0 && translations.every((t) => t.kept);
      const queued = (koChanged || srcChanged) && !allKept ? await enqueueTranslation(tx, "listing", targetId) : 0;
      return { report, queued };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 30_000 },
  );
  if (result.queued) scheduleTranslationRun({ targetType: "listing", targetId });
  if (parts.legalFixed) await syncGeocode("listing", targetId);
  const { getListing } = await import("./service");
  return { report: result.report, listing: await getListing(actor, targetId) };
}

/** POST /api/listings/:id/confirm-legal — BROKER of the listing's office confirms the (imported) legal particulars. */
export async function confirmLegal(actor: Actor, id: string, ip: string) {
  if (!can(actor.role, "listing:confirm_legal") || actor.role !== "BROKER") throw forbidden("법정 표시 항목은 공인중개사만 확인할 수 있습니다.");
  const db = getDb();
  const l = await db.listing.findUnique({ where: { id }, select: { id: true, officeId: true, status: true, legalImportedAt: true, legalConfirmedAt: true } });
  assertListingAccess(actor, l, "write");
  const now = new Date();
  await db.$transaction(async (tx) => {
    await tx.listing.update({ where: { id }, data: { legalConfirmedAt: now } });
    await writeAudit(tx, { actor, action: "listing.legal.confirm", targetType: "listing", targetId: id, before: { legalConfirmedAt: l!.legalConfirmedAt }, after: { legalConfirmedAt: now }, ip });
  });
  const { getListing } = await import("./service");
  return getListing(actor, id);
}

function assertReviewer(actor: Actor) {
  if (!can(actor.role, "listing:import_review") || actor.role !== "ADMIN") throw forbidden("불러온 자료 검토는 운영자만 할 수 있습니다.");
}

/** POST /api/listings/:id/import-review/complete {note?} — ADMIN */
export async function completeImportReview(actor: Actor, id: string, body: unknown, ip: string) {
  assertReviewer(actor);
  const note = typeof (body as { note?: unknown } | null)?.note === "string" ? ((body as { note: string }).note.trim().slice(0, 500) || null) : null;
  const db = getDb();
  const l = await db.listing.findUnique({ where: { id }, select: { id: true, officeId: true, status: true, importReview: true } });
  if (!l) throw notFound();
  if (l.importReview !== "REQUIRED") throw new ApiError(409, "IMPORT_REVIEW_NOT_REQUIRED", "검토할 불러온 자료가 없습니다.");
  const pending = await db.media.count({ where: { listingId: id, flag: SIBLING_UNIT_FLAG } });
  if (pending)
    throw new ApiError(409, "SIBLING_MEDIA_UNCONFIRMED", `다른 호실에서 불러온 실내 사진·영상 ${pending}개를 확인하거나 삭제하세요.`, { count: pending });
  const now = new Date();
  await db.$transaction(async (tx) => {
    const r = await tx.listing.updateMany({ where: { id, importReview: "REQUIRED" }, data: { importReview: "DONE", importReviewedBy: actor.id, importReviewedAt: now, importReviewNote: note } });
    if (r.count !== 1) throw new ApiError(409, "STATUS_CHANGED", "다른 사용자가 먼저 바꿨습니다. 새로고침 후 다시 시도하세요.");
    await writeAudit(tx, { actor, action: "listing.import.review", targetType: "listing", targetId: id, before: { importReview: "REQUIRED" }, after: { importReview: "DONE", note }, ip });
  });
  const { getListing } = await import("./service");
  return getListing(actor, id);
}

/** POST /api/listings/:id/media/confirm-sibling {ids?: string[], all?: true} — ADMIN confirms other-unit interior media. */
export async function confirmSiblingMedia(actor: Actor, id: string, body: unknown, ip: string) {
  assertReviewer(actor);
  const b = (body && typeof body === "object" ? body : {}) as { ids?: unknown; all?: unknown };
  const all = b.all === true;
  const ids = Array.isArray(b.ids) && b.ids.every((x) => typeof x === "string") ? (b.ids as string[]) : null;
  if (!all && (!ids || !ids.length)) throw new ApiError(400, "VALIDATION", "확인할 사진 ids 또는 all: true가 필요합니다.");
  const db = getDb();
  const l = await db.listing.findUnique({ where: { id }, select: { id: true } });
  if (!l) throw notFound();
  const rows = await db.media.findMany({ where: { listingId: id, flag: SIBLING_UNIT_FLAG, ...(all ? {} : { id: { in: ids! } }) }, select: { id: true } });
  if (!all && rows.length !== new Set(ids).size) throw new ApiError(400, "IDS_MISMATCH", "확인 대기 중인 다른 호실 사진만 보낼 수 있습니다.");
  await db.$transaction(async (tx) => {
    await tx.media.updateMany({ where: { id: { in: rows.map((r) => r.id) }, flag: SIBLING_UNIT_FLAG }, data: { flag: null } });
    await writeAudit(tx, { actor, action: "listing.media.confirm_sibling", targetType: "listing", targetId: id, after: { ids: rows.map((r) => r.id) }, ip });
  });
  const { getListing } = await import("./service");
  return { confirmed: rows.length, listing: await getListing(actor, id) };
}

/**
 * A BROKER edit of an imported part after the review was completed sends the listing back to review (REQUIRED).
 * `keys` (legal / est edits): the edited keys — only keys the import actually copied count. Deal terms
 * (VARIABLE_LEGAL_KEYS: dealType, deposit, rent, sale, mgmtFee, moveIn) are never imported, so editing only those
 * keeps the review DONE. Without `keys` every edit of the group counts. Returns the data to merge (or {}).
 */
export function importReviewAfterBrokerEdit(
  actor: Actor,
  l: { importReview: string; importedParts: unknown; importScope?: string | null; ptype?: string | null },
  touched: "legal" | "est" | "terms" | "text" | "media",
  keys?: readonly string[],
): { importReview?: "REQUIRED" } {
  if (actor.role !== "BROKER" || l.importReview !== "DONE") return {};
  const p = (l.importedParts ?? {}) as Partial<ImportParts>;
  let hit =
    touched === "legal" || touched === "est" ? !!p.legalFixed : touched === "terms" ? !!p.terms : touched === "text" ? !!p.text : !!p.media;
  if (hit && keys && touched === "legal") {
    const scope: ImportScope = l.importScope === "building" ? "building" : "unit";
    const copied: readonly string[] = legalKeysToCopy(scope, scope === "building" ? (p.legalExtra ?? []) : [], l.ptype ?? null);
    hit = keys.some((k) => copied.includes(k) && !VARIABLE_LEGAL_KEYS.includes(k as LegalKey));
  }
  if (hit && keys && touched === "est" && l.importScope === "building") hit = keys.some((k) => BUILDING_EST_KEYS.includes(k));
  return hit ? { importReview: "REQUIRED" } : {};
}
