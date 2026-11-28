import { defaultLegalFor, type ListingStatus } from "@/lib/listing-fields";
import { fallbackOrder, toDbLang, type ApiLang } from "@/lib/lang";
import { writeAudit } from "../audit";
import { ApiError, forbidden, notFound } from "../errors";
import { getDb, Prisma } from "../db";
import { canEditGroup, forbiddenListingFields, i18nGroupFor, type ListingFieldGroup } from "../rbac/fields";
import { assertListingAccess, listingScope, type Actor } from "../rbac/ownership";
import { can } from "../rbac/permissions";
import { getSetting } from "../settings";
import { getStorage } from "../storage";
import { listingInclude, missingFor, toPublicListing, toPublicListingCard, toStaffListing, toStaffListingRow, type ListingFull } from "./serialize";
import { planTransition, statusAfterEdit, type TransitionAction } from "./status";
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
    if (current.sec !== "rent" && patch.area !== null) throw new ApiError(400, "AREA_RENT_ONLY", "지역(동)은 임대 매물에만 있습니다.");
    data.area = patch.area;
    groups.push("area");
  }
  if (patch.legal && Object.keys(patch.legal).length) {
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

function pick(l: ListingFull, data: Record<string, unknown>) {
  const o: Record<string, unknown> = {};
  for (const k of Object.keys(data)) o[k] = (l as unknown as Record<string, unknown>)[k];
  return o;
}

export async function listListings(actor: Actor, q: { sec?: "rent" | "estate"; status?: ListingStatus; officeId?: string; take?: number; cursor?: string }) {
  const filters: Prisma.ListingWhereInput = {};
  if (q.sec) filters.sec = q.sec;
  if (q.status) filters.status = q.status;
  if (q.officeId) filters.officeId = q.officeId;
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
      const l = await tx.listing.create({
        data: {
          objType: defaults.objType,
          dealType: defaults.dealType,
          area: sec === "rent" ? "nohyeong" : null,
          ...(data as Prisma.ListingUncheckedCreateInput),
          sec,
          ptype,
          officeId: actor.officeId!,
          status: "draft",
          createdBy: actor.id,
          updatedBy: actor.id,
        },
      });
      await writeAudit(tx, { actor, action: "listing.create", targetType: "listing", targetId: l.id, after: l, ip });
      return l;
    },
    { isolationLevel: "Serializable" },
  );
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
  await db.$transaction(async (tx) => {
    await tx.listing.update({ where: { id }, data });
    await writeAudit(tx, {
      actor,
      action: nextStatus !== l!.status ? "listing.edit.reapproval" : "listing.edit",
      targetType: "listing",
      targetId: id,
      before: pick(l!, data),
      after: data,
      ip,
    });
  });
  return getListing(actor, id);
}

export async function deleteListing(actor: Actor, id: string, ip: string) {
  if (!can(actor.role, "listing:delete")) throw forbidden();
  const l = await load(id);
  assertListingAccess(actor, l, "write");
  if (l!.status !== "draft") throw new ApiError(409, "DELETE_DRAFT_ONLY", "작성 중(draft) 매물만 삭제할 수 있습니다. 공개 매물은 숨김 처리하세요.");
  const db = getDb();
  await db.$transaction(async (tx) => {
    await tx.listing.delete({ where: { id } });
    await writeAudit(tx, { actor, action: "listing.delete", targetType: "listing", targetId: id, before: { ...l!, media: l!.media.map((m) => m.storageKey) }, ip });
  });
  const storage = getStorage();
  for (const m of l!.media) {
    await storage.delete(m.storageKey).catch(() => {});
    if (m.thumbKey) await storage.delete(m.thumbKey).catch(() => {});
  }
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
  const contentChanged =
    !existing || existing.title !== input.title || existing.desc !== input.desc || existing.tags.join("\u0000") !== input.tags.join("\u0000");
  let reviewStatus = input.reviewStatus ?? existing?.reviewStatus ?? "draft";
  // non-reviewer edits invalidate a previous review
  if (!reviewer && contentChanged) reviewStatus = "draft";
  const source = lang === "ko" ? "original" : (input.source === "original" ? "human" : input.source ?? (existing?.source === "machine" && !contentChanged ? "machine" : "human"));
  const reviewedNow = reviewer && input.reviewStatus && input.reviewStatus !== "draft";
  if (reviewStatus === "published" && !input.title.trim()) throw new ApiError(400, "TITLE_REQUIRED", "제목 없이 공개할 수 없습니다.");

  const data = {
    title: input.title,
    desc: input.desc,
    tags: input.tags,
    source,
    reviewStatus,
    updatedBy: actor.id,
    ...(reviewedNow ? { reviewedBy: actor.id, reviewedAt: new Date() } : {}),
  } as const;
  const db = getDb();
  await db.$transaction(async (tx) => {
    const row = await tx.listingI18n.upsert({
      where: { listingId_lang: { listingId: id, lang: dbLang } },
      create: { listingId: id, lang: dbLang, ...data },
      update: data,
    });
    await writeAudit(tx, { actor, action: "listing.i18n", targetType: "listing", targetId: id, before: existing, after: row, ip });
  });
  return getListing(actor, id);
}

// ───────────── public (customer) ─────────────

export async function listPublicListings(q: { sec: "rent" | "estate"; area?: string; ptype?: string; lang: ApiLang; take?: number; cursor?: string }) {
  const order = fallbackOrder(q.lang);
  const take = Math.min(Math.max(q.take ?? 20, 1), 50);
  const where: Prisma.ListingWhereInput = {
    status: "approved",
    sec: q.sec,
    i18n: { some: { reviewStatus: "published", lang: { in: order.map(toDbLang) } } },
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
    items: page.map((l) => toPublicListingCard(l, order)).filter(Boolean),
    nextCursor: rows.length > take ? page[page.length - 1]!.id : null,
  };
}

export async function getPublicListing(id: string, lang: ApiLang) {
  const l = await load(id);
  if (!l || l.status !== "approved") throw notFound();
  const out = toPublicListing(l, fallbackOrder(lang));
  if (!out) throw notFound();
  return out;
}
