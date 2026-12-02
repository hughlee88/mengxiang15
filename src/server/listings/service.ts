import { defaultLegalFor, LEGAL_FIELDS, type ListingStatus } from "@/lib/listing-fields";
import { fallbackOrder, toDbLang, type ApiLang } from "@/lib/lang";
import { cleanFields, snapshotsDiffer, textSourceSnapshot } from "@/lib/translatable";
import { writeAudit } from "../audit";
import { ApiError, forbidden, notFound } from "../errors";
import { getDb, Prisma, type Tx } from "../db";
import { canEditGroup, forbiddenListingFields, i18nGroupFor, type ListingFieldGroup } from "../rbac/fields";
import { assertListingAccess, listingScope, type Actor } from "../rbac/ownership";
import { can } from "../rbac/permissions";
import { getSetting } from "../settings";
import { getStorage } from "../storage";
import { mediaFileKeys } from "../media/keys";
import { legalOf, listingInclude, missingFor, toPublicListing, toPublicListingCard, toStaffListing, toStaffListingRow, translationMissingFor, type ListingFull } from "./serialize";
import { planTransition, statusAfterEdit, type TransitionAction } from "./status";
import { nextListingNo, parseListingNo } from "./number";
import { enqueueTranslation, scheduleTranslationRun } from "../translate/jobs";
import { i18nPutSchema, listingCreateSchema, listingPatchSchema, parseEst, type ListingPatch } from "./validate";
import type { z } from "zod";

async function load(id: string): Promise<ListingFull | null> {
  return getDb().listing.findUnique({ where: { id }, include: listingInclude });
}

/** Convert a validated patch to Prisma column data. Returns changed groups. */
function patchToData(patch: ListingPatch, current: { ptype: ListingFull["ptype"]; sec: ListingFull["sec"]; est: unknown }) {
  const data: Prisma.ListingUncheckedUpdateInput = {};
  const groups: ListingFieldGroup[] = [];
  if (patch.area !== undefined) {
    // rent: required tab filter (老衡洞 / 莲洞 / 其他); estate: optional filter of the 房产 tab
    data.area = patch.area;
    groups.push("area");
  }
  if (patch.legal && Object.keys(patch.legal).length) {
    // HANDOFF 3.2: ★ items are for buildings only — a land listing cannot carry them (they would never be shown)
    if (current.ptype === "land") {
      const bad = LEGAL_FIELDS.filter((f) => f.buildingOnly && (patch.legal as Record<string, unknown>)[f.key] != null).map((f) => `legal.${f.key}`);
      if (bad.length) throw new ApiError(400, "FIELD_NOT_FOR_LAND", "토지 매물에는 건축물 항목을 입력하지 않습니다.", { fields: bad });
    }
    Object.assign(data, patch.legal);
    groups.push("legal");
  }
  if (patch.terms && Object.keys(patch.terms).length) {
    Object.assign(data, patch.terms);
    groups.push("terms");
  }
  if (patch.est && Object.keys(patch.est).length) {
    if (current.sec !== "estate") throw new ApiError(400, "EST_ESTATE_ONLY", "부동산 추가 항목은 부동산 매물에만 있습니다.");
    const r = parseEst(current.ptype, patch.est);
    if (!r.ok) throw new ApiError(400, "VALIDATION", "부동산 추가 항목이 올바르지 않습니다.", r.issues);
    const merged: Record<string, string | number> = { ...((current.est as Record<string, string | number>) ?? {}) };
    for (const k of Object.keys(patch.est)) delete merged[k];
    Object.assign(merged, r.value);
    data.est = merged;
    groups.push("est");
  }
  return { data, groups };
}

/**
 * F4: the Korean source changed → mark already reviewed/published translations stale.
 * They stay public (not unpublished); the flag is cleared when ADMIN/INTERPRETER saves that language again.
 */
export async function markTranslationsStale(tx: Tx, listingId: string, at = new Date()) {
  return tx.listingI18n.updateMany({
    where: { listingId, lang: { not: "ko" }, reviewStatus: { in: ["reviewed", "published"] } },
    data: { sourceChangedAt: at },
  });
}

function sourceSnapshotOf(l: { sec: ListingFull["sec"]; ptype: ListingFull["ptype"]; est: unknown } & Parameters<typeof legalOf>[0]) {
  return textSourceSnapshot({ sec: l.sec, ptype: l.ptype, legal: legalOf(l), est: (l.est as Record<string, unknown> | null) ?? {} });
}

function pick(l: ListingFull, data: Record<string, unknown>) {
  const o: Record<string, unknown> = {};
  for (const k of Object.keys(data)) o[k] = (l as unknown as Record<string, unknown>)[k];
  return o;
}

/**
 * `?q=` search: a listing number in any form ("R-00012", "r12", "12") matches that number exactly; otherwise a
 * case-insensitive substring of the listing number or the Korean / Chinese title.
 */
export function listingSearchFilter(qRaw: string | undefined): Prisma.ListingWhereInput | null {
  const q = (qRaw ?? "").trim().slice(0, 100);
  if (!q) return null;
  const parsed = parseListingNo(q);
  if (parsed) return { listingNo: parsed.listingNo };
  if (/^\d{1,9}$/.test(q)) {
    const n = BigInt(q);
    if (n < BigInt(1)) return { id: "__none__" };
    return { listingNo: { in: [parseListingNo(`R${q}`)!.listingNo, parseListingNo(`E${q}`)!.listingNo] } };
  }
  return {
    OR: [
      { listingNo: { contains: q, mode: "insensitive" } },
      { i18n: { some: { lang: { in: ["ko", "zh_CN"] }, title: { contains: q, mode: "insensitive" } } } },
    ],
  };
}

export async function listListings(actor: Actor, q: { sec?: "rent" | "estate"; status?: ListingStatus; officeId?: string; q?: string; take?: number; cursor?: string }) {
  const filters: Prisma.ListingWhereInput = {};
  if (q.sec) filters.sec = q.sec;
  if (q.status) filters.status = q.status;
  if (q.officeId) filters.officeId = q.officeId;
  const search = listingSearchFilter(q.q);
  if (search) Object.assign(filters, { AND: [search] });
  // scope is AND-ed so a filter can never widen what the actor may see
  const where: Prisma.ListingWhereInput = { AND: [listingScope(actor) as Prisma.ListingWhereInput, filters] };
  const take = Math.min(Math.max(q.take ?? 50, 1), 100);
  const rows = await getDb().listing.findMany({
    where,
    include: listingInclude,
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    take: take + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
  });
  const page = rows.slice(0, take);
  const rentCount = await getDb().listing.count({ where: { sec: "rent" } });
  const rentMax = await getSetting(getDb(), "listing.rent.maxCount");
  return {
    items: page.map(toStaffListingRow),
    nextCursor: rows.length > take ? page[page.length - 1]!.id : null,
    rentCount,
    rentMax,
  };
}

export async function getListing(actor: Actor, id: string) {
  const l = await load(id);
  assertListingAccess(actor, l, "read");
  return toStaffListing(l!, actor.role);
}

/** GET /api/listings/by-no/:listingNo — same access rules as getListing (404 when not visible). */
export async function getListingByNo(actor: Actor, listingNo: string) {
  const parsed = parseListingNo(listingNo);
  if (parsed) {
    const l = await getDb().listing.findUnique({ where: { listingNo: parsed.listingNo }, include: listingInclude });
    assertListingAccess(actor, l, "read");
    return toStaffListing(l!, actor.role);
  }
  // 숫자만 입력한 경우(예: "9", "00009"): 임대(R)·부동산(E) 중 이 사용자가 볼 수 있는 것을 찾는다.
  const digits = /^\s*0*(\d{1,9})\s*$/.exec(listingNo ?? "");
  if (!digits) throw notFound();
  const visible = [];
  for (const prefix of ["R", "E"]) {
    const cand = parseListingNo(`${prefix}-${digits[1]}`);
    if (!cand) continue;
    const l = await getDb().listing.findUnique({ where: { listingNo: cand.listingNo }, include: listingInclude });
    try {
      assertListingAccess(actor, l, "read");
      visible.push(l!);
    } catch {
      /* not visible to this user */
    }
  }
  if (visible.length === 0) throw notFound();
  if (visible.length > 1) {
    throw new ApiError(409, "LISTING_NO_AMBIGUOUS", "같은 숫자의 임대(R)·부동산(E) 물건이 모두 있습니다. R 또는 E를 붙여 입력하세요.", {
      candidates: visible.map((x) => x.listingNo),
    });
  }
  return toStaffListing(visible[0]!, actor.role);
}

export async function createListing(actor: Actor, body: unknown, ip: string) {
  if (!can(actor.role, "listing:create")) throw forbidden();
  if (!actor.officeId) throw new ApiError(400, "NO_OFFICE", "소속 중개사무소가 없는 계정입니다.");
  const input = listingCreateSchema.parse(body);
  if (input.sec === "estate" && !input.ptype) throw new ApiError(400, "PTYPE_REQUIRED", "부동산 유형을 선택하세요.");
  const ptype = input.sec === "rent" ? null : input.ptype!;
  const { sec, ptype: _p, ...patch } = input;
  void _p;
  const denied = forbiddenListingFields(actor.role, patch);
  if (denied.length) throw forbidden("이 항목은 수정할 수 없습니다.", { fields: denied });

  const db = getDb();
  const created = await db.$transaction(
    async (tx) => {
      if (sec === "rent") {
        const max = await getSetting(tx, "listing.rent.maxCount");
        const n = await tx.listing.count({ where: { sec: "rent" } });
        if (n >= max) throw new ApiError(409, "RENT_LIMIT", `임대 매물은 최대 ${max}건까지 등록할 수 있습니다.`, { max, count: n });
      }
      const { data } = patchToData(patch, { ptype, sec, est: {} });
      const defaults = defaultLegalFor(sec, ptype);
      const listingNo = await nextListingNo(tx, sec);
      const l = await tx.listing.create({
        data: {
          objType: defaults.objType,
          dealType: defaults.dealType,
          area: sec === "rent" ? "nohyeong" : null,
          ...(data as Prisma.ListingUncheckedCreateInput),
          listingNo,
          sec,
          ptype,
          officeId: actor.officeId!,
          status: "draft",
          createdBy: actor.id,
          updatedBy: actor.id,
        },
      });
      await writeAudit(tx, { actor, action: "listing.create", targetType: "listing", targetId: l.id, after: l, ip });
      const queued = await enqueueTranslation(tx, "listing", l.id);
      return { ...l, queued };
    },
    { isolationLevel: "Serializable" },
  );
  if (created.queued) scheduleTranslationRun({ targetType: "listing", targetId: created.id });
  return getListing(actor, created.id);
}

export async function updateListing(actor: Actor, id: string, body: unknown, ip: string) {
  if (!can(actor.role, "listing:update")) throw forbidden();
  const l = await load(id);
  assertListingAccess(actor, l, "write");
  const raw = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const denied = forbiddenListingFields(actor.role, raw);
  if (denied.length) throw forbidden("이 항목은 수정할 수 없습니다.", { fields: denied });
  const patch = listingPatchSchema.parse(raw);
  const { data, groups } = patchToData(patch, l!);
  if (!groups.length) return toStaffListing(l!, actor.role);
  const nextStatus = statusAfterEdit(actor.role, l!.status, groups);
  if (nextStatus !== l!.status) {
    data.status = nextStatus;
    data.submittedAt = new Date();
    data.approvedAt = null;
    data.approvedBy = null;
  }
  data.updatedBy = actor.id;
  const db = getDb();
  const queued = await db.$transaction(async (tx) => {
    const updated = await tx.listing.update({ where: { id }, data });
    let queued = 0;
    if (snapshotsDiffer(sourceSnapshotOf(l!), sourceSnapshotOf(updated))) {
      await markTranslationsStale(tx, id);
      queued = await enqueueTranslation(tx, "listing", id);
    }
    await writeAudit(tx, {
      actor,
      action: nextStatus !== l!.status ? "listing.edit.reapproval" : "listing.edit",
      targetType: "listing",
      targetId: id,
      before: pick(l!, data),
      after: data,
      ip,
    });
    return queued;
  });
  if (queued) scheduleTranslationRun({ targetType: "listing", targetId: id });
  return getListing(actor, id);
}

export async function deleteListing(actor: Actor, id: string, ip: string) {
  if (!can(actor.role, "listing:delete")) throw forbidden();
  const l = await load(id);
  assertListingAccess(actor, l, "write");
  if (l!.status !== "draft") throw new ApiError(409, "DELETE_DRAFT_ONLY", "작성 중(draft) 매물만 삭제할 수 있습니다. 공개 매물은 숨김 처리하세요.");
  const db = getDb();
  // raw originals (자료 올리기) are deleted with the draft (rows cascade; files removed below)
  const raw = await db.rawAsset.findMany({ where: { listingId: id }, select: { id: true, storageKey: true, status: true } });
  await db.$transaction(async (tx) => {
    await tx.listing.delete({ where: { id } });
    await writeAudit(tx, { actor, action: "listing.delete", targetType: "listing", targetId: id, before: { ...l!, media: l!.media.map((m) => m.storageKey), rawAssets: raw }, ip });
  });
  const storage = getStorage();
  // served file, thumbnail and kept original upload (raw/… originals are removed below with their raw_assets rows)
  for (const m of l!.media) for (const k of mediaFileKeys(m)) await storage.delete(k).catch(() => {});
  for (const r of raw) await storage.delete(r.storageKey).catch(() => {});
  return { id, deleted: true };
}

export async function transitionListing(actor: Actor, id: string, action: TransitionAction, reason: string | undefined, ip: string) {
  const l = await load(id);
  // read access first (404 for other offices), then write ownership for brokers
  assertListingAccess(actor, l, actor.role === "ADMIN" ? "read" : "write");
  const to = planTransition(actor.role, action, l!.status, { missing: missingFor(l!), reason });
  const now = new Date();
  const data: Prisma.ListingUncheckedUpdateInput = { status: to, updatedBy: actor.id };
  if (action === "submit") Object.assign(data, { submittedAt: now, rejectReason: null });
  if (action === "approve" || action === "unhide") Object.assign(data, { approvedAt: now, approvedBy: actor.id, hiddenAt: null, rejectReason: null });
  if (action === "reject") Object.assign(data, { rejectReason: reason!.trim(), approvedAt: null, approvedBy: null });
  if (action === "hide") Object.assign(data, { hiddenAt: now });
  if (action === "withdraw") Object.assign(data, { approvedAt: null, approvedBy: null });
  const db = getDb();
  await db.$transaction(async (tx) => {
    // optimistic concurrency: only transition from the status we validated against
    const r = await tx.listing.updateMany({ where: { id, status: l!.status }, data: data as Prisma.ListingUncheckedUpdateManyInput });
    if (r.count !== 1) throw new ApiError(409, "STATUS_CHANGED", "다른 사용자가 상태를 먼저 바꿨습니다. 새로고침 후 다시 시도하세요.");
    await writeAudit(tx, { actor, action: `listing.${action}`, targetType: "listing", targetId: id, before: { status: l!.status }, after: { status: to, reason: reason ?? null }, ip });
  });
  return getListing(actor, id);
}

export async function putListingI18n(actor: Actor, id: string, lang: ApiLang, body: unknown, ip: string) {
  const l = await load(id);
  assertListingAccess(actor, l, "read");
  const group = i18nGroupFor(lang);
  if (!canEditGroup(actor.role, group)) throw forbidden(lang === "ko" ? "한국어 원문은 운영자·중개사만 수정할 수 있습니다." : "번역문은 운영자·통역원만 수정할 수 있습니다.");
  // brokers write only their own office's listings
  if (actor.role === "BROKER") assertListingAccess(actor, l, "write");
  const input: z.infer<typeof i18nPutSchema> = i18nPutSchema.parse(body);
  const reviewer = canEditGroup(actor.role, "i18n:review");
  if (input.reviewStatus && !reviewer) throw forbidden("검수 상태는 운영자·통역원만 바꿀 수 있습니다.");

  const dbLang = toDbLang(lang);
  const existing = l!.i18n.find((r) => r.lang === dbLang) ?? null;
  if (lang === "ko" && input.fields && Object.keys(cleanFields(input.fields)).length)
    throw new ApiError(400, "FIELDS_NOT_ALLOWED", "한국어 원문에는 번역 항목(fields)이 없습니다. 법정 표시 항목은 매물 정보에서 수정하세요.");
  const prevFields = cleanFields(existing?.fields);
  const fields = lang === "ko" ? {} : input.fields !== undefined ? cleanFields(input.fields) : prevFields;
  const textChanged =
    !existing || existing.title !== input.title || existing.desc !== input.desc || existing.tags.join("\u0000") !== input.tags.join("\u0000");
  const contentChanged = textChanged || JSON.stringify(Object.entries(prevFields).sort()) !== JSON.stringify(Object.entries(fields).sort());
  let reviewStatus = input.reviewStatus ?? existing?.reviewStatus ?? "draft";
  // non-reviewer edits invalidate a previous review
  if (!reviewer && contentChanged) reviewStatus = "draft";
  const source = lang === "ko" ? "original" : (input.source === "original" ? "human" : input.source ?? (existing?.source === "machine" && !contentChanged ? "machine" : "human"));
  const reviewedNow = reviewer && input.reviewStatus && input.reviewStatus !== "draft";
  if (reviewStatus === "published" && !input.title.trim()) throw new ApiError(400, "TITLE_REQUIRED", "제목 없이 공개할 수 없습니다.");
  if (reviewStatus === "published" && lang !== "ko") {
    // every Korean free-text value (listing legal/est + office name/addr/brokerName) needs a translation first
    const missing = translationMissingFor(l!, lang, fields);
    if (missing.length)
      throw new ApiError(422, "TRANSLATION_INCOMPLETE", "번역되지 않은 항목이 있어 공개할 수 없습니다: " + missing.map((m) => m.label).join(", "), { lang, missing });
  }

  const data = {
    title: input.title,
    desc: input.desc,
    tags: input.tags,
    fields,
    source,
    reviewStatus,
    updatedBy: actor.id,
    // a translator (re)saving this language has looked at the current source (and any machine suggestion)
    ...(lang !== "ko" ? { sourceChangedAt: null, machineSuggestion: Prisma.DbNull } : {}),
    ...(reviewedNow ? { reviewedBy: actor.id, reviewedAt: new Date() } : {}),
  } as const;
  const db = getDb();
  const queued = await db.$transaction(async (tx) => {
    const row = await tx.listingI18n.upsert({
      where: { listingId_lang: { listingId: id, lang: dbLang } },
      create: { listingId: id, lang: dbLang, ...data },
      update: data,
    });
    if (lang === "ko" && existing && textChanged) await markTranslationsStale(tx, id);
    await writeAudit(tx, { actor, action: "listing.i18n", targetType: "listing", targetId: id, before: existing, after: row, ip });
    // Korean original saved → machine drafts for zh-CN / en (autoTranslate flag)
    return lang === "ko" && textChanged ? enqueueTranslation(tx, "listing", id) : 0;
  });
  if (queued) scheduleTranslationRun({ targetType: "listing", targetId: id });
  return getListing(actor, id);
}

// ───────────── public (customer) ─────────────

export async function listPublicListings(q: { sec: "rent" | "estate"; area?: string; ptype?: string; lang: ApiLang; take?: number; cursor?: string }) {
  const order = fallbackOrder(q.lang);
  const take = Math.min(Math.max(q.take ?? 20, 1), 50);
  // must match pickPublicText(): published zh-CN/en, or (for ko) the ko original with a title
  const textOk: Prisma.ListingI18nWhereInput[] = [{ reviewStatus: "published", lang: { in: order.map(toDbLang) } }];
  if (q.lang === "ko") textOk.push({ lang: "ko", title: { not: "" } });
  const where: Prisma.ListingWhereInput = {
    status: "approved",
    sec: q.sec,
    i18n: { some: { OR: textOk } },
  };
  if (q.area) where.area = q.area as never;
  if (q.ptype) where.ptype = q.ptype as never;
  const rows = await getDb().listing.findMany({
    where,
    include: listingInclude,
    orderBy: [{ approvedAt: "desc" }, { id: "desc" }],
    take: take + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
  });
  const page = rows.slice(0, take);
  return {
    items: page.map((l) => toPublicListingCard(l, q.lang)).filter(Boolean),
    nextCursor: rows.length > take ? page[page.length - 1]!.id : null,
  };
}

export async function getPublicListing(id: string, lang: ApiLang) {
  const l = await load(id);
  if (!l || l.status !== "approved") throw notFound();
  const out = toPublicListing(l, lang);
  if (!out) throw notFound();
  return out;
}
