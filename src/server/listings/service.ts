import { defaultLegalFor, LEGAL_FIELDS, type ListingStatus } from "@/lib/listing-fields";
import { fallbackOrder, toDbLang, type ApiLang } from "@/lib/lang";
import { cleanFields, cleanFieldSources, snapshotsDiffer, textSourceSnapshot } from "@/lib/translatable";
import { SIBLING_UNIT_FLAG } from "@/lib/listing-fields";
import { writeAudit } from "../audit";
import { ApiError, forbidden, notFound } from "../errors";
import { getDb, Prisma, type Tx } from "../db";
import { LISTING_PARTNER_ACTIVE } from "../partner-status";
import { canEditGroup, forbiddenListingFields, i18nGroupFor, type ListingFieldGroup } from "../rbac/fields";
import { assertListingAccess, listingScope, type Actor } from "../rbac/ownership";
import { can } from "../rbac/permissions";
import { getSetting } from "../settings";
import { mediaFileKeys } from "../media/keys";
import { deleteUnreferencedKeys } from "../media/refs";
import { legalOf, legalUnconfirmed, listingInclude, missingFor, toPublicListing, toPublicListingCard, toStaffListing, toStaffListingRow, translationMissingFor, type ListingFull } from "./serialize";
import { planTransition, statusAfterEdit, type TransitionAction } from "./status";
import { nextListingNo, parseListingNo } from "./number";
import { enqueueTranslation, scheduleTranslationRun } from "../translate/jobs";
import { i18nPutSchema, listingCreateSchema, listingPatchSchema, parseEst, type ListingPatch } from "./validate";
import { importReviewAfterBrokerEdit } from "./import";
import { findOrCreateProperty, propertySuggestions } from "../properties/service";
import { notifyListingImportReview } from "../notify/service";
import type { z } from "zod";
import { rankSimilar } from "@/lib/listing-picks";
import { formatE6, pointOf } from "@/lib/geo";
import { manualLocationData, syncGeocode } from "../geo/sync";

async function load(id: string): Promise<ListingFull | null> {
  return getDb().listing.findUnique({ where: { id }, include: listingInclude });
}

/** Convert a validated patch to Prisma column data. Returns changed groups. */
function patchToData(
  patch: ListingPatch,
  current: { ptype: ListingFull["ptype"]; sec: ListingFull["sec"]; est: unknown; linkUrl?: string | null; lat?: { toString(): string } | null; lng?: { toString(): string } | null },
) {
  const data: Prisma.ListingUncheckedUpdateInput = {};
  const groups: ListingFieldGroup[] = [];
  if (patch.property !== undefined || patch.propertyId !== undefined) groups.push("property");
  if (patch.area !== undefined) {
    // rent: required tab filter (老衡洞 / 莲洞 / 其他); estate: optional filter of the 房产 tab
    data.area = patch.area;
    groups.push("area");
  }
  // optional external link (already normalized by zExternalLink); unchanged value → no edit (no re-approval)
  if (patch.linkUrl !== undefined && patch.linkUrl !== (current.linkUrl ?? null)) {
    data.linkUrl = patch.linkUrl;
    groups.push("link");
  }
  // 지도 좌표: unchanged value → no edit. Never a re-approval group (status rules: src/server/listings/status.ts).
  // A staff point is "manual" (the geocoder never touches it); null removes it → automatic (주소로 찾기) may take over.
  if (patch.location !== undefined) {
    const cur = pointOf(current);
    const next = patch.location;
    const same = next === null ? cur === null : cur !== null && formatE6(cur.latE6) === next.lat && formatE6(cur.lngE6) === next.lng;
    if (!same) {
      Object.assign(data, manualLocationData(next));
      groups.push("location");
    }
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

/** property / propertyId of a patch → listings.property_id (find-or-create by normalized address). undefined = untouched. */
async function resolvePropertyId(tx: Tx, actorId: string, patch: ListingPatch): Promise<string | null | undefined> {
  if (patch.property !== undefined && patch.propertyId !== undefined) throw new ApiError(400, "VALIDATION", "property와 propertyId 중 하나만 보내세요.");
  if (patch.propertyId !== undefined) {
    if (patch.propertyId === null) return null;
    const p = await tx.property.findUnique({ where: { id: patch.propertyId }, select: { id: true } });
    if (!p) throw new ApiError(404, "PROPERTY_NOT_FOUND", "호실을 찾을 수 없습니다.");
    return p.id;
  }
  if (patch.property !== undefined) return patch.property === null ? null : (await findOrCreateProperty(tx, actorId, patch.property)).id;
  return undefined;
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

/** 번역 검수 대기: no published, up-to-date zh-CN translation (customers read zh-CN, so it is not fully public yet) */
export const ZH_TODO_FILTER: Prisma.ListingWhereInput = { NOT: { i18n: { some: { lang: "zh_CN", reviewStatus: "published", sourceChangedAt: null } } } };

/**
 * Rent listings counted against listing.rent.maxCount: every rent listing except 계약 완료(비공개) ones (decision
 * 2026-12-13 — a contracted rental is off the market; "다시 공개" checks the limit again).
 */
export const RENT_LIMIT_WHERE: Prisma.ListingWhereInput = { sec: "rent", status: { not: "contracted" } };

export async function listListings(actor: Actor, q: { sec?: "rent" | "estate"; status?: ListingStatus; officeId?: string; q?: string; zh?: "todo"; take?: number; cursor?: string }) {
  const filters: Prisma.ListingWhereInput = {};
  if (q.zh === "todo") Object.assign(filters, ZH_TODO_FILTER);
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
  const rentCount = await getDb().listing.count({ where: RENT_LIMIT_WHERE });
  const rentMax = await getSetting(getDb(), "listing.rent.maxCount");
  return {
    items: page.map(toStaffListingRow),
    nextCursor: rows.length > take ? page[page.length - 1]!.id : null,
    /** platform-wide totals: ADMIN only (brokers must not see other offices' numbers) — null for everyone else */
    rentCount: actor.role === "ADMIN" ? rentCount : null,
    rentMax: actor.role === "ADMIN" ? rentMax : null,
    /** the platform-wide rent cap is reached (new rent listings are refused) — safe to show to anyone */
    rentFull: rentCount >= rentMax,
  };
}

export async function getListing(actor: Actor, id: string) {
  const l = await load(id);
  assertListingAccess(actor, l, "read");
  return withSuggestions(actor, l!);
}

/** staff detail + propertySuggestions (earlier listings of this unit / building to import from; BROKER / ADMIN) */
async function withSuggestions(actor: Actor, l: ListingFull) {
  return { ...toStaffListing(l, actor.role), propertySuggestions: await propertySuggestions(actor, l) };
}

/** GET /api/listings/by-no/:listingNo — same access rules as getListing (404 when not visible). */
export async function getListingByNo(actor: Actor, listingNo: string) {
  const parsed = parseListingNo(listingNo);
  if (parsed) {
    const l = await getDb().listing.findUnique({ where: { listingNo: parsed.listingNo }, include: listingInclude });
    assertListingAccess(actor, l, "read");
    return withSuggestions(actor, l!);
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
  return withSuggestions(actor, visible[0]!);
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
        const n = await tx.listing.count({ where: RENT_LIMIT_WHERE });
        if (n >= max) throw new ApiError(409, "RENT_LIMIT", `임대 매물은 최대 ${max}건까지 등록할 수 있습니다.`, { max, count: n });
      }
      const { data } = patchToData(patch, { ptype, sec, est: {} });
      const propertyId = await resolvePropertyId(tx, actor.id, patch);
      if (propertyId !== undefined) data.propertyId = propertyId;
      const defaults = defaultLegalFor(sec, ptype);
      const listingNo = await nextListingNo(tx, sec);
      const l = await tx.listing.create({
        data: {
          objType: defaults.objType,
          dealType: defaults.dealType,
          area: sec === "rent" ? "nohyeong" : null,
          ...(data as Prisma.ListingUncheckedCreateInput),
          ...(patch.legal && Object.keys(patch.legal).length ? { legalConfirmedAt: new Date() } : {}),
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
  // automatic point from 소재지 (bounded wait, never fails the save)
  await syncGeocode("listing", created.id);
  return getListing(actor, created.id);
}

export async function updateListing(actor: Actor, id: string, body: unknown, ip: string) {
  if (!can(actor.role, "listing:update")) throw forbidden();
  const l = await load(id);
  assertListingAccess(actor, l, "write");
  const raw = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  // ADMIN may also edit legal / terms / est while imported data awaits the platform review (owner decision 2026-12-04)
  const reviewEdit = actor.role === "ADMIN" && l!.importReview === "REQUIRED";
  const denied = forbiddenListingFields(actor.role, raw, { importReviewRequired: reviewEdit });
  if (denied.length) throw forbidden("이 항목은 수정할 수 없습니다.", { fields: denied });
  const patch = listingPatchSchema.parse(raw);
  const { data, groups } = patchToData(patch, l!);
  if (!groups.length) return getListing(actor, id);
  const nextStatus = statusAfterEdit(actor.role, l!.status, groups);
  if (nextStatus !== l!.status) {
    data.status = nextStatus;
    data.submittedAt = new Date();
    data.approvedAt = null;
    data.approvedBy = null;
    // a contracted listing edited into re-approval leaves the 계약 완료(비공개) state
    data.contractClosedAt = null;
    data.contractClosedBy = null;
  }
  const now = new Date();
  const legalTouched = groups.includes("legal") || groups.includes("est");
  if (actor.role === "BROKER" && groups.includes("legal")) data.legalConfirmedAt = now; // any broker save of legal fields = confirmation
  // ADMIN changed legal particulars during the import review → the broker (legally responsible) confirms again
  if (actor.role === "ADMIN" && legalTouched) Object.assign(data, { legalImportedAt: now, legalConfirmedAt: null });
  // only edits of imported values reopen the review (deal terms such as deposit / rent are never imported)
  const editedKeys = { legal: Object.keys(patch.legal ?? {}), est: Object.keys(patch.est ?? {}), terms: undefined };
  for (const g of groups)
    if (g === "legal" || g === "est" || g === "terms") Object.assign(data, importReviewAfterBrokerEdit(actor, l!, g, editedKeys[g]));
  data.updatedBy = actor.id;
  const db = getDb();
  const queued = await db.$transaction(async (tx) => {
    const propertyId = await resolvePropertyId(tx, actor.id, patch);
    if (propertyId !== undefined) data.propertyId = propertyId;
    const updated = await tx.listing.update({ where: { id }, data });
    let queued = 0;
    if (snapshotsDiffer(sourceSnapshotOf(l!), sourceSnapshotOf(updated))) {
      await markTranslationsStale(tx, id);
      queued = await enqueueTranslation(tx, "listing", id);
    }
    await writeAudit(tx, {
      actor,
      action: reviewEdit && (legalTouched || groups.includes("terms")) ? "listing.edit.import_review" : nextStatus !== l!.status ? "listing.edit.reapproval" : "listing.edit",
      targetType: "listing",
      targetId: id,
      before: pick(l!, data),
      after: data,
      ip,
    });
    return queued;
  });
  if (queued) scheduleTranslationRun({ targetType: "listing", targetId: id });
  // 소재지 changed / staff point removed → automatic point (bounded wait, never fails the save; manual points untouched)
  if (groups.includes("legal") || groups.includes("location")) await syncGeocode("listing", id);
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
  // served file, thumbnail and kept original upload, and the raw originals (rows are gone now). Objects still referenced
  // by media of another listing (이전 자료 불러오기 shares files) are kept.
  await deleteUnreferencedKeys([...l!.media.flatMap((m) => mediaFileKeys(m)), ...raw.map((r) => r.storageKey)]);
  return { id, deleted: true };
}

/** 계약 완료(비공개) / 다시 공개 pressed again (or the other side was first): no change, this message instead */
const NOOP_NOTICE: Partial<Record<TransitionAction, { already: ListingStatus; notice: string }>> = {
  close_contract: { already: "contracted", notice: "이미 계약 완료(비공개) 상태입니다. 바뀐 것은 없습니다." },
  relist: { already: "approved", notice: "이미 공개 중인 매물입니다. 바뀐 것은 없습니다." },
};

export async function transitionListing(actor: Actor, id: string, action: TransitionAction, reason: string | undefined, ip: string) {
  const l = await load(id);
  // read access first (404 for other offices), then write ownership for brokers
  assertListingAccess(actor, l, actor.role === "ADMIN" ? "read" : "write");
  const noop = NOOP_NOTICE[action];
  // first one wins: a second 계약 완료 / 다시 공개 press is a no-op with a clear message (permission still checked)
  if (noop && l!.status === noop.already) {
    if (!can(actor.role, `listing:${action}` as Parameters<typeof can>[1])) throw forbidden();
    return { ...(await getListing(actor, id)), changed: false, notice: noop.notice };
  }
  const to = planTransition(actor.role, action, l!.status, {
    missing: missingFor(l!), reason, legalUnconfirmed: legalUnconfirmed(l!), importReviewRequired: l!.importReview === "REQUIRED",
  });
  const now = new Date();
  const data: Prisma.ListingUncheckedUpdateInput = { status: to, updatedBy: actor.id };
  const publish = action === "approve" || action === "unhide";
  if (action === "submit") Object.assign(data, { submittedAt: now, rejectReason: null });
  if (publish) Object.assign(data, { approvedAt: now, approvedBy: actor.id, hiddenAt: null, rejectReason: null, ...(l!.firstApprovedAt ? {} : { firstApprovedAt: now }) });
  if (action === "reject") Object.assign(data, { rejectReason: reason!.trim(), approvedAt: null, approvedBy: null });
  if (action === "hide") Object.assign(data, { hiddenAt: now });
  if (action === "withdraw") Object.assign(data, { approvedAt: null, approvedBy: null, contractClosedAt: null, contractClosedBy: null });
  // 계약 완료(비공개): approvedAt / approvedBy and the translations stay as they are → relist needs no re-approval
  if (action === "close_contract") Object.assign(data, { contractClosedAt: now, contractClosedBy: actor.id });
  if (action === "relist") Object.assign(data, { contractClosedAt: null, contractClosedBy: null });
  const db = getDb();
  try {
    await db.$transaction(
      async (tx) => {
        if (action === "relist" && l!.sec === "rent") {
          // a contracted rental did not count toward the active rent limit; coming back it does again
          const max = await getSetting(tx, "listing.rent.maxCount");
          const n = await tx.listing.count({ where: { AND: [RENT_LIMIT_WHERE, { id: { not: id } }] } });
          if (n >= max) throw new ApiError(409, "RENT_LIMIT", `임대 매물은 최대 ${max}건까지 공개할 수 있습니다. 다른 임대 매물을 정리한 뒤 다시 공개하세요.`, { max, count: n });
        }
        // optimistic concurrency: only transition from the status we validated against
        const r = await tx.listing.updateMany({ where: { id, status: l!.status }, data: data as Prisma.ListingUncheckedUpdateManyInput });
        if (r.count !== 1) throw new ApiError(409, "STATUS_CHANGED", "다른 사용자가 상태를 먼저 바꿨습니다. 새로고침 후 다시 시도하세요.");
        await writeAudit(tx, { actor, action: `listing.${action}`, targetType: "listing", targetId: id, before: { status: l!.status }, after: { status: to, reason: reason ?? null }, ip });
        if (publish) {
          // the published listing becomes the unit's own record for future re-listing; reviewed imports lose their import flags
          if (l!.propertyId) await tx.property.update({ where: { id: l!.propertyId }, data: { masterListingId: id } });
          await tx.media.updateMany({ where: { listingId: id, flag: SIBLING_UNIT_FLAG }, data: { flag: null } });
        }
        if (action === "submit" && l!.importReview === "REQUIRED")
          await notifyListingImportReview(tx, {
            listingId: id, listingNo: l!.listingNo, officeName: l!.office.name, sourceListingNo: l!.importedFrom?.listingNo ?? "",
            scope: l!.importScope === "building" ? "building" : "unit", at: now,
          });
      },
      action === "relist" ? { isolationLevel: "Serializable" } : undefined,
    );
  } catch (e) {
    // the other side was faster with the same 계약 완료 / 다시 공개 → same no-op answer
    if (noop && e instanceof ApiError && e.code === "STATUS_CHANGED") {
      const cur = await db.listing.findUnique({ where: { id }, select: { status: true } });
      if (cur?.status === noop.already) return { ...(await getListing(actor, id)), changed: false, notice: noop.notice };
    }
    throw e;
  }
  return { ...(await getListing(actor, id)), changed: true, notice: null as string | null };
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
  if (lang === "ko" && input.confirmFields?.length) throw new ApiError(400, "FIELDS_NOT_ALLOWED", "한국어 원문에는 번역 항목이 없습니다.");
  // per-field sources: a changed (or new) translation, or one the translator confirms, now corresponds to the current
  // Korean value; unchanged ones keep the value they were made from (→ still stale if the Korean changed)
  const currentSnap = sourceSnapshotOf(l!);
  const prevSources = cleanFieldSources(existing?.fieldSources);
  const confirm = new Set(input.confirmFields ?? []);
  const fieldSources: Record<string, string> = {};
  for (const [k, v] of Object.entries(fields)) {
    const refresh = prevFields[k] !== v || confirm.has(k) || prevSources[k] === undefined;
    const src = refresh ? currentSnap[k] : prevSources[k];
    if (src !== undefined) fieldSources[k] = src;
  }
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
    const missing = translationMissingFor(l!, lang, fields, fieldSources);
    if (missing.length)
      throw new ApiError(422, "TRANSLATION_INCOMPLETE", "번역되지 않은 항목이 있어 공개할 수 없습니다: " + missing.map((m) => m.label).join(", "), { lang, missing });
  }

  const data = {
    title: input.title,
    desc: input.desc,
    tags: input.tags,
    fields,
    ...(lang !== "ko" ? { fieldSources } : {}),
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
    if (lang === "ko" && textChanged) {
      const back = importReviewAfterBrokerEdit(actor, l!, "text");
      if (back.importReview) await tx.listing.update({ where: { id }, data: back });
    }
    await writeAudit(tx, { actor, action: "listing.i18n", targetType: "listing", targetId: id, before: existing, after: row, ip });
    // Korean original saved → machine drafts for zh-CN (autoTranslate flag)
    return lang === "ko" && textChanged ? enqueueTranslation(tx, "listing", id) : 0;
  });
  if (queued) scheduleTranslationRun({ targetType: "listing", targetId: id });
  return getListing(actor, id);
}

// ───────────── public (customer) ─────────────

/**
 * Customer feed query. `oneMonth`: only listings whose minimum rental period is at most 1 month (可租1个月 filter;
 * listings without a minimum period are excluded). Combines with `area` / `ptype`.
 */
export async function listPublicListings(q: { sec: "rent" | "estate"; area?: string; ptype?: string; oneMonth?: boolean; lang: ApiLang; take?: number; cursor?: string }) {
  const order = fallbackOrder(q.lang);
  const take = Math.min(Math.max(q.take ?? 20, 1), 50);
  // must match pickPublicText(): published zh-CN, or (for ko) the ko original with a title
  const textOk: Prisma.ListingI18nWhereInput[] = [{ reviewStatus: "published", lang: { in: order.map(toDbLang) } }];
  if (q.lang === "ko") textOk.push({ lang: "ko", title: { not: "" } });
  const where: Prisma.ListingWhereInput = {
    status: "approved",
    sec: q.sec,
    i18n: { some: { OR: textOk } },
    // 거래 중단: listings of a deactivated office are hidden (src/server/partner-status.ts)
    ...LISTING_PARTNER_ACTIVE,
  };
  if (q.area) where.area = q.area as never;
  if (q.ptype) where.ptype = q.ptype as never;
  if (q.oneMonth) where.minMonths = { lte: 1 };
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

/**
 * 相似房源: up to `n` other approved listings of the same section — same area first, then the closest minimum rental
 * period, then newest (lib/listing-picks rankSimilar). Candidates come from the public feed query (newest 40).
 */
export async function listSimilarPublicListings(current: { id: string; sec: "rent" | "estate"; area: string | null; minMonths: number | null }, lang: ApiLang, n = 3) {
  const { items } = await listPublicListings({ sec: current.sec, lang, take: 40 });
  const cards = items.filter((x): x is NonNullable<typeof x> => !!x);
  return rankSimilar(current, cards, n);
}

export async function getPublicListing(id: string, lang: ApiLang) {
  const l = await load(id);
  if (!l || l.status !== "approved" || !l.office.active) throw notFound();
  const out = toPublicListing(l, lang);
  if (!out) throw notFound();
  return out;
}
