/**
 * Content registration (HANDOFF 2.7 / W3): 쇼핑 상품, 관광지, 여행 상품, 제휴 상점(광고).
 *
 *  - Owners: SELLER (own shop items), AGENCY (own tours / travel products), ADVERTISER (own partner page), ADMIN (all).
 *    Suppliers never approve; their edits of published content go back to `pending` (src/server/content/status.ts).
 *  - Korean original text = content_i18n ko row; zh-CN = machine draft (translation_jobs, target "content") →
 *    interpreter review → published. Customers never see unreviewed machine text.
 *  - Fee split (HANDOFF 3.6 B): shop items / travel products / partners get version 1 copied from the category
 *    template on creation; only ADMIN edits it (PUT /api/products/:ownerType/:ownerId/fee-split); owners read it.
 *    Price changes return FEE_SPLIT_EXCEEDS_PRICE warnings (checkProductFeeSplitAgainstPrice).
 */
import { z } from "zod";
import { formatE6, pointOf } from "@/lib/geo";
import { manualLocationData, syncGeocode, type GeoKind } from "../geo/sync";
import { CONTENT_SLUGS, CONTENT_TYPES, SHOP_CATEGORIES, SHOP_CATEGORY_KEYS, SLUG_OF, isNewOnlyCategory, type ContentType, type ShopCategory } from "@/lib/content-fields";
import { toDbLang, type ApiLang } from "@/lib/lang";
import { writeAudit } from "../audit";
import { ApiError, forbidden, notFound } from "../errors";
import { getDb, Prisma, type Db, type Tx } from "../db";
import { contentHiddenByPartner } from "../partner-status";
import { can } from "../rbac/permissions";
import type { Actor } from "../rbac/ownership";
import { checkProductFeeSplitAgainstPrice, initProductFeeSplitFromTemplate } from "../settlement/product-fee-splits";
import { getStorage } from "../storage";
import { contentTargetId, enqueueTranslation, scheduleTranslationRun } from "../translate/jobs";
import { assertContentAccess, canCreateContent, contentScope, OWN_ACTION } from "./access";
import { cleanExtra, contentTranslationMissing } from "./i18n";
import { delegate, loadContent, loadMany, ownerRef, type ContentFull, type ContentRow } from "./repo";
import { ADMIN_ONLY_FIELDS, createSchema, i18nPutSchema, patchSchema } from "./schemas";
import { approvalMissing, toStaffContent, toStaffContentRow } from "./serialize";
import { contentStatusAfterEdit, planContentTransition, type ContentAction } from "./status";

type DbLike = Db | Tx;

/** URL segment → type: "shop-items" | "tours" | "travel-products" | "partners" (or the enum name). Unknown → 404. */
export function parseContentType(slugOrType: string): ContentType {
  const s = slugOrType.trim();
  if (CONTENT_SLUGS[s]) return CONTENT_SLUGS[s];
  const up = s.toUpperCase().replace(/-/g, "_");
  if ((CONTENT_TYPES as readonly string[]).includes(up)) return up as ContentType;
  throw notFound();
}

/** fee split owner type (tours have no price → no split) */
const FEE_OWNER: Partial<Record<ContentType, "SHOP_ITEM" | "TRAVEL_PRODUCT" | "PARTNER">> = { SHOP_ITEM: "SHOP_ITEM", TRAVEL_PRODUCT: "TRAVEL_PRODUCT", PARTNER: "PARTNER" };

function isManager(actor: Actor) {
  return can(actor.role, "content:manage");
}

function assertMayWrite(actor: Actor, type: ContentType) {
  if (!isManager(actor) && !can(actor.role, OWN_ACTION[type])) throw forbidden();
}

function deniedFields(actor: Actor, type: ContentType, body: unknown): string[] {
  if (isManager(actor) || !body || typeof body !== "object") return [];
  return ADMIN_ONLY_FIELDS[type].filter((k) => (body as Record<string, unknown>)[k] !== undefined);
}

async function view(db: DbLike, actor: Actor, type: ContentType, id: string) {
  const c = await loadContent(db, type, id);
  assertContentAccess(actor, c ? ownerRef(type, c.row) : null, "read");
  return toStaffContent(c!, actor.role);
}

// ───────────────────────────── staff reads ─────────────────────────────

const listQuery = z.object({
  status: z.enum(["draft", "pending", "approved", "hidden"]).optional(),
  q: z.string().max(100).optional(),
  cat: z.enum(SHOP_CATEGORY_KEYS as [ShopCategory, ...ShopCategory[]]).optional(),
  agencyId: z.string().max(40).optional(),
  take: z.coerce.number().int().min(1).max(100).optional(),
  cursor: z.string().max(40).optional(),
});
export const parseContentListQuery = (sp: URLSearchParams) => listQuery.parse(Object.fromEntries(sp));

/** GET /api/content/:type — staff list, scoped (ADMIN all; owner own; INTERPRETER non-draft) */
export async function listContent(actor: Actor, type: ContentType, q: z.infer<typeof listQuery>, db: Db = getDb()) {
  if (!can(actor.role, "content:read")) throw forbidden();
  const and: object[] = [contentScope(actor, type)];
  if (q.status) and.push({ status: q.status });
  if (q.cat && type === "SHOP_ITEM") and.push({ cat: q.cat });
  if (q.agencyId && (type === "TOUR" || type === "TRAVEL_PRODUCT")) and.push({ agencyId: q.agencyId });
  const term = q.q?.trim();
  if (term) {
    const ids = (await db.contentI18n.findMany({ where: { ownerType: type, lang: { in: ["ko", "zh_CN"] }, title: { contains: term, mode: "insensitive" } }, select: { ownerId: true } })).map((x) => x.ownerId);
    and.push({ OR: [{ id: { in: ids } }, { id: term }] });
  }
  const take = q.take ?? 50;
  const rows = await delegate(db, type).findMany({
    where: { AND: and },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    take: take + 1,
    ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
  });
  const page = rows.slice(0, take);
  // 거래 중단 (src/server/partner-status.ts): approved rows hidden from customers because the agency / supplier is inactive
  const hidden = await contentHiddenByPartner(db, type, page);
  return {
    items: (await loadMany(db, type, page)).map((c) => ({ ...toStaffContentRow(c, actor.role), partnerInactive: hidden.has(c.row.id) })),
    nextCursor: rows.length > take ? page[page.length - 1]!.id : null,
  };
}

/** GET /api/content/:type/:id */
export async function getContent(actor: Actor, type: ContentType, id: string, db: Db = getDb()) {
  if (!can(actor.role, "content:read")) throw forbidden();
  return view(db, actor, type, id);
}

// ───────────────────────────── create / update ─────────────────────────────

type KoInput = { title?: string; desc?: string; tags?: string[]; extra?: Record<string, string | null | undefined> };

function mergeKo(type: ContentType, cur: { title: string; desc: string; tags: string[]; extra: unknown } | null, input: KoInput | undefined) {
  const base = { title: cur?.title ?? "", desc: cur?.desc ?? "", tags: cur?.tags ?? [], extra: cleanExtra(type, cur?.extra) };
  if (!input) return { next: base, changed: false };
  const extra: Record<string, string> = { ...base.extra };
  for (const [k, v] of Object.entries(input.extra ?? {})) {
    if (v === undefined) continue;
    if (v === null || !String(v).trim()) delete extra[k];
    else extra[k] = String(v);
  }
  const next = { title: input.title ?? base.title, desc: input.desc ?? base.desc, tags: input.tags ?? base.tags, extra: cleanExtra(type, extra) };
  const changed = next.title !== base.title || next.desc !== base.desc || next.tags.join("\u0000") !== base.tags.join("\u0000") || JSON.stringify(Object.entries(next.extra).sort()) !== JSON.stringify(Object.entries(base.extra).sort());
  return { next, changed };
}

/** demo openSell / HANDOFF 2.7: 중고 상품은 하자 설명 필수 ("없음" is fine) */
function assertDefect(type: ContentType, cond: string | undefined, ko: { extra: Record<string, string> }) {
  if (type === "SHOP_ITEM" && cond === "USED" && !ko.extra.defect?.trim())
    throw new ApiError(400, "DEFECT_REQUIRED", "중고 상품은 하자 설명을 입력해야 합니다. 하자가 없으면 '없음'이라고 적어 주세요.");
}

/** 2026-12-09: 화장품·건강보조식품 sells new goods only — a USED item is refused (create, edit of cat or cond) */
export function assertCondForCat(type: ContentType, cat: string | undefined, cond: string | undefined) {
  if (type === "SHOP_ITEM" && cond === "USED" && isNewOnlyCategory(cat))
    throw new ApiError(400, "USED_NOT_ALLOWED", `${SHOP_CATEGORIES[cat as ShopCategory].ko} 분류는 새 상품만 등록할 수 있습니다. 상태를 '새 상품'으로 바꾸세요.`, { cat });
}

async function assertSellerUser(db: DbLike, userId: string | null | undefined) {
  if (!userId) throw new ApiError(400, "SELLER_REQUIRED", "판매자 계정을 지정하세요.");
  const u = await db.user.findUnique({ where: { id: userId }, select: { role: true, status: true } });
  if (!u || u.role !== "SELLER") throw new ApiError(400, "NOT_SELLER", "중고 판매자 계정이 아닙니다.");
}

/**
 * 플랫폼 매입 상품 fields (ADMIN; owner decision 2026-12-09). Returns the columns to write + warnings.
 *  - SELLER items never carry a source / supplier / cost (400 PURCHASE_NOT_FOR_SELLER if sent; cleared when an item is
 *    switched to SELLER).
 *  - PLATFORM: SUPPLIER needs an existing supplier (a newly chosen one must be active); OWN_STOCK has no supplier; a
 *    cost needs a source; cost ≥ 0 (schema); with a cost the sale price must be > 0.
 *  - Saving without source or cost is allowed (legacy items) → warning PURCHASE_INFO_MISSING (badge in the editor /
 *    list; orders of such items record cost null and are flagged in settlement). Cost above the price → NEGATIVE_MARGIN.
 */
export async function resolvePurchase(
  db: DbLike,
  sellerType: string,
  input: { purchaseSource?: string | null; shopSupplierId?: string | null; unitCost?: bigint | null },
  cur: { purchaseSource: string | null; shopSupplierId: string | null; unitCost: bigint | null } | null,
  price: bigint | null,
) {
  const sent = input.purchaseSource !== undefined || input.shopSupplierId !== undefined || input.unitCost !== undefined;
  if (sellerType !== "PLATFORM") {
    if (sent && (input.purchaseSource != null || input.shopSupplierId != null || input.unitCost != null))
      throw new ApiError(400, "PURCHASE_NOT_FOR_SELLER", "직접 판매자 상품에는 공급자·매입가를 넣지 않습니다. 판매자 몫은 수수료 배분으로 정해집니다.");
    return { data: { purchaseSource: null, shopSupplierId: null, unitCost: null }, warnings: [] as string[] };
  }
  const source = (input.purchaseSource !== undefined ? input.purchaseSource : (cur?.purchaseSource ?? null)) as "SUPPLIER" | "OWN_STOCK" | null;
  let supplierId = input.shopSupplierId !== undefined ? input.shopSupplierId : (cur?.shopSupplierId ?? null);
  const unitCost = input.unitCost !== undefined ? input.unitCost : (cur?.unitCost ?? null);
  if (source !== "SUPPLIER") {
    if (input.shopSupplierId) throw new ApiError(400, "SUPPLIER_NOT_ALLOWED", "공급자는 '상품 공급자에게 매입'을 고른 경우에만 지정합니다.");
    supplierId = null;
  } else {
    if (!supplierId) throw new ApiError(400, "SUPPLIER_REQUIRED", "상품 공급자를 선택하세요 (공급자가 없으면 '플랫폼 자체 재고').");
    const sup = await db.shopSupplier.findUnique({ where: { id: supplierId }, select: { active: true } });
    if (!sup) throw new ApiError(400, "SUPPLIER_NOT_FOUND", "상품 공급자를 찾을 수 없습니다.");
    if (!sup.active && supplierId !== cur?.shopSupplierId) throw new ApiError(400, "SUPPLIER_INACTIVE", "거래 중지된 공급자는 새로 지정할 수 없습니다.");
  }
  if (unitCost !== null && !source) throw new ApiError(400, "PURCHASE_SOURCE_REQUIRED", "매입가를 넣으려면 매입처(공급자 또는 자체 재고)를 고르세요.");
  if (unitCost !== null && (price === null || price <= BigInt(0))) throw new ApiError(400, "PRICE_REQUIRED_FOR_COST", "매입가를 넣은 상품은 판매가(0원보다 큼)가 있어야 합니다.");
  const warnings: string[] = [];
  if (!source || unitCost === null) warnings.push("PURCHASE_INFO_MISSING");
  else if (price !== null && unitCost > price) warnings.push("NEGATIVE_MARGIN");
  return { data: { purchaseSource: source, shopSupplierId: supplierId, unitCost }, warnings };
}

async function assertAgency(db: DbLike, agencyId: string | null | undefined, required: boolean) {
  if (!agencyId) {
    if (required) throw new ApiError(400, "AGENCY_REQUIRED", "여행사를 지정하세요.");
    return;
  }
  if (!(await db.agency.findUnique({ where: { id: agencyId }, select: { id: true } }))) throw new ApiError(400, "AGENCY_NOT_FOUND", "여행사가 없습니다.");
}

/** a travel product may link a platform tour (agencyId null) or a tour of its own agency */
async function assertTourLink(db: DbLike, tourId: string | null | undefined, agencyId: string | null | undefined) {
  if (!tourId) return;
  const t = await db.tour.findUnique({ where: { id: tourId }, select: { agencyId: true } });
  if (!t) throw new ApiError(400, "TOUR_NOT_FOUND", "관광지가 없습니다.");
  if (t.agencyId && t.agencyId !== agencyId) throw new ApiError(400, "TOUR_NOT_ALLOWED", "다른 여행사의 관광지에는 연결할 수 없습니다.");
}

async function upsertKo(tx: Tx, actor: Actor, type: ContentType, id: string, ko: { title: string; desc: string; tags: string[]; extra: Record<string, string> }) {
  const data = { title: ko.title, desc: ko.desc, tags: ko.tags, extra: ko.extra, source: "original" as const, updatedBy: actor.id };
  await tx.contentI18n.upsert({
    where: { ownerType_ownerId_lang: { ownerType: type, ownerId: id, lang: "ko" } },
    create: { ownerType: type, ownerId: id, lang: "ko", reviewStatus: "draft", ...data },
    update: data,
  });
}

/** Korean original changed → reviewed / published translations are flagged stale (they stay public). */
async function markContentStale(tx: Tx, type: ContentType, id: string, at = new Date()) {
  await tx.contentI18n.updateMany({ where: { ownerType: type, ownerId: id, lang: { not: "ko" }, reviewStatus: { in: ["reviewed", "published"] } }, data: { sourceChangedAt: at } });
}

const hasText = (ko: { title: string; desc: string; tags: string[]; extra: Record<string, string> }) => !!(ko.title.trim() || ko.desc.trim() || ko.tags.length || Object.keys(ko.extra).length);

/** POST /api/content/:type */
export async function createContent(actor: Actor, type: ContentType, body: unknown, ip: string, db: Db = getDb()) {
  if (!canCreateContent(actor, type)) throw forbidden();
  const denied = deniedFields(actor, type, body);
  if (denied.length) throw forbidden("이 항목은 운영자만 입력할 수 있습니다.", { fields: denied });
  const b = createSchema(type).parse(body) as Record<string, unknown> & { ko?: KoInput };
  const { ko: koIn, location, ...fields } = b as typeof b & { location?: LocationInput };
  const ko = mergeKo(type, null, koIn).next;
  const data: Record<string, unknown> = { ...fields, ...(location ? manualLocationData(location) : {}) };
  const manager = isManager(actor);
  let purchaseWarnings: string[] = [];

  if (type === "SHOP_ITEM") {
    if (fields.price == null) throw new ApiError(400, "PRICE_REQUIRED", "가격을 입력하세요.");
    if (manager) {
      const st = (fields.sellerType as string | undefined) ?? "PLATFORM";
      data.sellerType = st;
      if (st === "SELLER") await assertSellerUser(db, fields.sellerId as string | null);
      else data.sellerId = null;
      data.official = (fields.official as boolean | undefined) ?? st === "PLATFORM";
      const pr = await resolvePurchase(db, st, fields as never, null, fields.price as bigint);
      Object.assign(data, pr.data);
      purchaseWarnings = pr.warnings;
    } else {
      Object.assign(data, { sellerType: "SELLER", sellerId: actor.id, official: false, authCertified: false });
    }
    assertCondForCat(type, fields.cat as string, fields.cond as string);
    assertDefect(type, fields.cond as string, ko);
  }
  if (type === "TOUR") {
    if (manager) await assertAgency(db, fields.agencyId as string | null, false);
    else data.agencyId = actor.agencyId;
  }
  if (type === "TRAVEL_PRODUCT") {
    if (fields.price == null) throw new ApiError(400, "PRICE_REQUIRED", "가격을 입력하세요.");
    if (manager) await assertAgency(db, fields.agencyId as string | null, true);
    else data.agencyId = actor.agencyId;
    await assertTourLink(db, fields.tourId as string | null, data.agencyId as string | null);
  }
  if (type === "PARTNER" && !ko.title.trim()) ko.title = String(fields.name ?? "");

  const res = await db.$transaction(async (tx) => {
    const row = await delegate(tx, type).create({ data: { ...data, status: "draft", createdBy: actor.id, updatedBy: actor.id } });
    await upsertKo(tx, actor, type, row.id, ko);
    const feeOwner = FEE_OWNER[type];
    const split = feeOwner ? await initProductFeeSplitFromTemplate(tx, feeOwner, row.id, actor) : null;
    await writeAudit(tx, { actor, action: `content.create`, targetType: type, targetId: row.id, after: { ...row, ko }, ip });
    const queued = hasText(ko) ? await enqueueTranslation(tx, "content", contentTargetId(type, row.id)) : 0;
    return { id: row.id, warnings: [...(split?.warnings ?? []), ...purchaseWarnings], queued };
  });
  if (res.queued) scheduleTranslationRun({ targetType: "content", targetId: contentTargetId(type, res.id) });
  await syncPlace(type, res.id, db);
  return { item: await view(db, actor, type, res.id), warnings: res.warnings };
}

type LocationInput = { lat: string; lng: string } | null;

/**
 * 지도 좌표 (tours / partners): columns to write, {} when the stored point is the same. A staff point is "manual" (never
 * touched by the geocoder); null removes it → the automatic point from the Korean address may take over.
 */
function locationChange(cur: ContentRow, next: LocationInput): Record<string, unknown> {
  const p = pointOf(cur);
  const same = next === null ? p === null : p !== null && formatE6(p.latE6) === next.lat && formatE6(p.lngE6) === next.lng;
  return same ? {} : manualLocationData(next);
}

const GEO_KIND: Partial<Record<ContentType, GeoKind>> = { TOUR: "tour", PARTNER: "partner" };

/** tours / partners: automatic point from the Korean address (bounded wait, never fails the save; manual points untouched) */
async function syncPlace(type: ContentType, id: string, db: Db) {
  const kind = GEO_KIND[type];
  if (kind) await syncGeocode(kind, id, {}, db);
}

/** PATCH /api/content/:type/:id */
export async function updateContent(actor: Actor, type: ContentType, id: string, body: unknown, ip: string, db: Db = getDb()) {
  assertMayWrite(actor, type);
  const c = await loadContent(db, type, id);
  assertContentAccess(actor, c ? ownerRef(type, c.row) : null, "write");
  const denied = deniedFields(actor, type, body);
  if (denied.length) throw forbidden("이 항목은 운영자만 수정할 수 있습니다.", { fields: denied });
  const b = patchSchema(type).parse(body) as Record<string, unknown> & { ko?: KoInput };
  const { ko: koIn, location, ...fields } = b as typeof b & { location?: LocationInput };
  const cur = c!.row;
  const koRow = c!.i18n.find((r) => r.lang === "ko") ?? null;
  const { next: ko, changed: koChanged } = mergeKo(type, koRow, koIn);

  const data: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) if (v !== undefined && JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)) !== JSON.stringify((cur as unknown as Record<string, unknown>)[k], (_k, x) => (typeof x === "bigint" ? x.toString() : x))) data[k] = v;

  if (location !== undefined) Object.assign(data, locationChange(cur, location));

  let purchaseWarnings: string[] = [];
  if (type === "SHOP_ITEM") {
    if ("price" in data && data.price == null) throw new ApiError(400, "PRICE_REQUIRED", "가격을 입력하세요.");
    const st = (data.sellerType as string | undefined) ?? cur.sellerType;
    if (data.sellerType !== undefined || data.sellerId !== undefined) {
      if (st === "SELLER") await assertSellerUser(db, (data.sellerId as string | null | undefined) ?? cur.sellerId);
      else data.sellerId = null;
    }
    // 플랫폼 매입 상품: validated whenever the item is PLATFORM-sold (or becomes SELLER: cleared); only changes are written
    if (isManager(actor)) {
      const pr = await resolvePurchase(
        db, st!, { purchaseSource: fields.purchaseSource as never, shopSupplierId: fields.shopSupplierId as never, unitCost: fields.unitCost as never },
        { purchaseSource: cur.purchaseSource ?? null, shopSupplierId: cur.shopSupplierId ?? null, unitCost: cur.unitCost ?? null },
        (data.price as bigint | undefined) ?? cur.price ?? null,
      );
      for (const k of ["purchaseSource", "shopSupplierId", "unitCost"] as const) {
        if (pr.data[k] !== ((cur as unknown as Record<string, unknown>)[k] ?? null)) data[k] = pr.data[k];
        else delete data[k];
      }
      purchaseWarnings = pr.warnings;
    }
    assertCondForCat(type, (data.cat as string | undefined) ?? cur.cat, (data.cond as string | undefined) ?? cur.cond);
    assertDefect(type, (data.cond as string | undefined) ?? cur.cond, ko);
  }
  if (type === "TOUR" && data.agencyId !== undefined) await assertAgency(db, data.agencyId as string | null, false);
  if (type === "TRAVEL_PRODUCT") {
    if ("price" in data && data.price == null) throw new ApiError(400, "PRICE_REQUIRED", "가격을 입력하세요.");
    if (data.agencyId !== undefined) await assertAgency(db, data.agencyId as string | null, true);
    if (data.tourId !== undefined || data.agencyId !== undefined)
      await assertTourLink(db, (data.tourId as string | null | undefined) === undefined ? cur.tourId : (data.tourId as string | null), (data.agencyId as string | null | undefined) ?? cur.agencyId);
    const minP = (data.minPeople as number | null | undefined) === undefined ? cur.minPeople : (data.minPeople as number | null);
    const cap = (data.capacity as number | null | undefined) === undefined ? cur.capacity : (data.capacity as number | null);
    if (minP != null && cap != null && minP > cap) throw new ApiError(400, "PEOPLE_RANGE", "최소 인원이 최대 인원보다 큽니다.");
  }
  if (!Object.keys(data).length && !koChanged) return { item: toStaffContent(c!, actor.role), warnings: purchaseWarnings };

  let nextStatus = contentStatusAfterEdit(actor.role, cur.status);
  // 명품은 정품 확인이 있어야만 공개된다(사업자 결정). 공개 중인 명품에서 정품 확인을 끄거나,
  // 정품 확인 없이 명품으로 바꾸면 누가 수정했든 승인 대기로 되돌린다.
  if (type === "SHOP_ITEM" && (nextStatus === "approved" || nextStatus === "hidden")) {
    const cat = (data.cat as string | undefined) ?? cur.cat;
    const certified = (data.authCertified as boolean | undefined) ?? cur.authCertified;
    if (cat === "luxury" && !certified) nextStatus = "pending";
  }
  if (nextStatus !== cur.status) Object.assign(data, { status: nextStatus, submittedAt: new Date(), approvedAt: null, approvedBy: null });
  data.updatedBy = actor.id;

  const feeOwner = FEE_OWNER[type];
  const priceWarnings = feeOwner && data.price !== undefined ? (await checkProductFeeSplitAgainstPrice(db, feeOwner, id, data.price as bigint)).warnings : [];

  const queued = await db.$transaction(async (tx) => {
    const r = await delegate(tx, type).updateMany({ where: { id, updatedAt: cur.updatedAt }, data });
    if (r.count !== 1) throw new ApiError(409, "STATUS_CHANGED", "다른 사용자가 먼저 수정했습니다. 새로고침 후 다시 시도하세요.");
    let q = 0;
    if (koChanged) {
      await upsertKo(tx, actor, type, id, ko);
      await markContentStale(tx, type, id);
      q = await enqueueTranslation(tx, "content", contentTargetId(type, id));
    }
    const before = Object.fromEntries(Object.keys(data).map((k) => [k, (cur as unknown as Record<string, unknown>)[k]]));
    await writeAudit(tx, {
      actor, action: nextStatus !== cur.status ? "content.edit.reapproval" : "content.edit", targetType: type, targetId: id,
      before: { ...before, ...(koChanged ? { ko: koRow ? { title: koRow.title, desc: koRow.desc, tags: koRow.tags, extra: koRow.extra } : null } : {}) },
      after: { ...data, ...(koChanged ? { ko } : {}), ...(priceWarnings.length ? { warnings: priceWarnings } : {}) }, ip,
    });
    return q;
  });
  if (queued) scheduleTranslationRun({ targetType: "content", targetId: contentTargetId(type, id) });
  if (koChanged || "lat" in data) await syncPlace(type, id, db);
  return { item: await view(db, actor, type, id), warnings: [...priceWarnings, ...purchaseWarnings] };
}

/** DELETE /api/content/:type/:id — drafts only (published content is hidden / withdrawn instead). */
export async function deleteContent(actor: Actor, type: ContentType, id: string, ip: string, db: Db = getDb()) {
  assertMayWrite(actor, type);
  const c = await loadContent(db, type, id);
  assertContentAccess(actor, c ? ownerRef(type, c.row) : null, "write");
  if (c!.row.status !== "draft") throw new ApiError(409, "DELETE_DRAFT_ONLY", "작성 중(draft)인 항목만 삭제할 수 있습니다. 공개된 항목은 숨김 처리하세요.");
  if (type === "TOUR" && (await db.travelProduct.count({ where: { tourId: id } }))) throw new ApiError(409, "IN_USE", "이 관광지에 연결된 여행 상품이 있습니다.");
  await db.$transaction(async (tx) => {
    await tx.contentI18n.deleteMany({ where: { ownerType: type, ownerId: id } });
    await tx.media.deleteMany({ where: { ownerType: type, ownerId: id } });
    await delegate(tx, type).delete({ where: { id } });
    await writeAudit(tx, { actor, action: "content.delete", targetType: type, targetId: id, before: { ...c!.row, media: c!.media.map((m) => m.storageKey) }, ip });
  });
  for (const m of c!.media) {
    await getStorage().delete(m.storageKey).catch(() => {});
    if (m.thumbKey) await getStorage().delete(m.thumbKey).catch(() => {});
  }
  return { id, deleted: true };
}

/** POST /api/content/:type/:id/transition {action, reason?} */
export async function transitionContent(actor: Actor, type: ContentType, id: string, action: ContentAction, reason: string | undefined, ip: string, db: Db = getDb()) {
  if (!can(actor.role, "content:approve")) assertMayWrite(actor, type);
  const c = await loadContent(db, type, id);
  assertContentAccess(actor, c ? ownerRef(type, c.row) : null, can(actor.role, "content:approve") ? "read" : "write");
  const to = planContentTransition(actor.role, action, c!.row.status, { missing: approvalMissing(c!), reason });
  const now = new Date();
  const data: Record<string, unknown> = { status: to, updatedBy: actor.id };
  if (action === "submit") Object.assign(data, { submittedAt: now, rejectReason: null });
  if (action === "approve" || action === "unhide") Object.assign(data, { approvedAt: now, approvedBy: actor.id, hiddenAt: null, rejectReason: null, ...(c!.row.submittedAt ? {} : { submittedAt: now }) });
  if (action === "reject") Object.assign(data, { rejectReason: reason!.trim(), approvedAt: null, approvedBy: null });
  if (action === "hide") Object.assign(data, { hiddenAt: now });
  if (action === "withdraw") Object.assign(data, { approvedAt: null, approvedBy: null });
  await db.$transaction(async (tx) => {
    const r = await delegate(tx, type).updateMany({ where: { id, status: c!.row.status }, data });
    if (r.count !== 1) throw new ApiError(409, "STATUS_CHANGED", "다른 사용자가 상태를 먼저 바꿨습니다. 새로고침 후 다시 시도하세요.");
    await writeAudit(tx, { actor, action: `content.${action}`, targetType: type, targetId: id, before: { status: c!.row.status }, after: { status: to, reason: reason ?? null }, ip });
  });
  return view(db, actor, type, id);
}

// ───────────────────────────── translations ─────────────────────────────

/** PUT /api/content/:type/:id/i18n/:lang — ko: owner / ADMIN; zh-CN: ADMIN / INTERPRETER (review + publish). */
export async function putContentI18n(actor: Actor, type: ContentType, id: string, lang: ApiLang, body: unknown, ip: string, db: Db = getDb()) {
  const c = await loadContent(db, type, id);
  assertContentAccess(actor, c ? ownerRef(type, c.row) : null, "read");
  const translator = can(actor.role, "content:i18n:translate");
  if (lang === "ko") {
    if (!isManager(actor)) {
      assertMayWrite(actor, type);
      assertContentAccess(actor, ownerRef(type, c!.row), "write");
    }
  } else if (!translator) throw forbidden("번역문은 운영자·통역원만 수정할 수 있습니다.");
  const input = i18nPutSchema(type).parse(body);
  if (lang === "ko" && input.reviewStatus) throw new ApiError(400, "REVIEW_NOT_ALLOWED", "한국어 원문에는 검수 상태가 없습니다.");

  const dbLang = toDbLang(lang);
  const existing = c!.i18n.find((r) => r.lang === dbLang) ?? null;
  const prevExtra = cleanExtra(type, existing?.extra);
  const extra = input.extra !== undefined ? cleanExtra(type, input.extra) : prevExtra;
  const textChanged = !existing || existing.title !== input.title || existing.desc !== input.desc || existing.tags.join("\u0000") !== input.tags.join("\u0000");
  const contentChanged = textChanged || JSON.stringify(Object.entries(prevExtra).sort()) !== JSON.stringify(Object.entries(extra).sort());

  const now = new Date();
  if (lang === "ko") {
    assertDefect(type, c!.row.cond, { extra });
    if (!contentChanged) return view(db, actor, type, id);
    const nextStatus = contentStatusAfterEdit(actor.role, c!.row.status);
    const queued = await db.$transaction(async (tx) => {
      await upsertKo(tx, actor, type, id, { title: input.title, desc: input.desc, tags: input.tags, extra });
      await markContentStale(tx, type, id, now);
      const upd: Record<string, unknown> = { updatedBy: actor.id };
      if (nextStatus !== c!.row.status) Object.assign(upd, { status: nextStatus, submittedAt: now, approvedAt: null, approvedBy: null });
      await delegate(tx, type).update({ where: { id }, data: upd });
      await writeAudit(tx, { actor, action: nextStatus !== c!.row.status ? "content.i18n.ko.reapproval" : "content.i18n", targetType: type, targetId: id, before: existing, after: { lang, ...input, extra }, ip });
      return enqueueTranslation(tx, "content", contentTargetId(type, id));
    });
    if (queued) scheduleTranslationRun({ targetType: "content", targetId: contentTargetId(type, id) });
    await syncPlace(type, id, db);
    return view(db, actor, type, id);
  }

  let reviewStatus = input.reviewStatus ?? existing?.reviewStatus ?? "draft";
  if (reviewStatus === "published") {
    const ko = c!.i18n.find((r) => r.lang === "ko") ?? null;
    const missing = contentTranslationMissing(type, ko ? { title: ko.title, desc: ko.desc, extra: ko.extra } : null, { title: input.title, desc: input.desc, extra });
    if (missing.length) throw new ApiError(422, "TRANSLATION_INCOMPLETE", "번역되지 않은 항목이 있어 공개할 수 없습니다: " + missing.map((m) => m.label).join(", "), { lang, missing });
  }
  if (!input.reviewStatus && contentChanged && existing && existing.reviewStatus !== "draft") reviewStatus = existing.reviewStatus; // translator edit keeps its own review state
  const source = input.source ?? (existing?.source === "machine" && !contentChanged ? "machine" : "human");
  const reviewedNow = !!input.reviewStatus && input.reviewStatus !== "draft";
  const data = {
    title: input.title, desc: input.desc, tags: input.tags, extra, source, reviewStatus, updatedBy: actor.id,
    sourceChangedAt: null, machineSuggestion: Prisma.DbNull,
    ...(reviewedNow ? { reviewedBy: actor.id, reviewedAt: now } : {}),
  } as const;
  await db.$transaction(async (tx) => {
    const row = await tx.contentI18n.upsert({
      where: { ownerType_ownerId_lang: { ownerType: type, ownerId: id, lang: dbLang } },
      create: { ownerType: type, ownerId: id, lang: dbLang, ...data },
      update: data,
    });
    await writeAudit(tx, { actor, action: "content.i18n", targetType: type, targetId: id, before: existing, after: row, ip });
  });
  return view(db, actor, type, id);
}

// ───────────────────────────── approval queue ─────────────────────────────

/**
 * GET /api/admin/content/pending — ADMIN: everything waiting for approval (content of all types + pending listings),
 * oldest submission first.
 */
export async function approvalQueue(actor: Actor, db: Db = getDb()) {
  if (!can(actor.role, "content:approve") || !can(actor.role, "listing:approve")) throw forbidden();
  const items: {
    type: ContentType | "LISTING"; id: string; ref: string | null; titleKo: string | null; status: string; submittedAt: string | null;
    owner: { kind: string; id: string | null; name: string | null }; missingCount: number; url: string;
    /** LISTING only: imported data awaits the ADMIN import review (approve blocked until completed) */
    needsImportReview?: boolean;
    /** the zh-CN translation is published and up to date → customers (zh-CN) see it as soon as it is approved */
    zhPublished: boolean;
  }[] = [];
  const userIds = new Set<string>();
  const agencyIds = new Set<string>();
  const perType: ContentFull[] = [];
  for (const type of CONTENT_TYPES) {
    const rows: ContentRow[] = await delegate(db, type).findMany({ where: { status: "pending" }, orderBy: [{ submittedAt: "asc" }, { id: "asc" }], take: 200 });
    for (const c of await loadMany(db, type, rows)) {
      perType.push(c);
      if (c.row.sellerType === "SELLER" && c.row.sellerId) userIds.add(c.row.sellerId);
      if (c.row.agencyId) agencyIds.add(c.row.agencyId);
    }
  }
  const [users, agencies] = await Promise.all([
    userIds.size ? db.user.findMany({ where: { id: { in: [...userIds] } }, select: { id: true, name: true } }) : [],
    agencyIds.size ? db.agency.findMany({ where: { id: { in: [...agencyIds] } }, select: { id: true, name: true } }) : [],
  ]);
  const uName = new Map(users.map((u) => [u.id, u.name]));
  const aName = new Map(agencies.map((a) => [a.id, a.name]));
  for (const c of perType) {
    const r = c.row;
    const owner =
      c.type === "SHOP_ITEM"
        ? r.sellerType === "SELLER" ? { kind: "SELLER", id: r.sellerId ?? null, name: uName.get(r.sellerId ?? "") ?? null } : { kind: "PLATFORM", id: null, name: null }
        : c.type === "PARTNER" ? { kind: "PARTNER", id: r.id, name: r.name ?? null }
          : r.agencyId ? { kind: "AGENCY", id: r.agencyId, name: aName.get(r.agencyId) ?? null } : { kind: "PLATFORM", id: null, name: null };
    items.push({
      type: c.type, id: r.id, ref: null, titleKo: c.i18n.find((x) => x.lang === "ko")?.title ?? null, status: r.status, submittedAt: r.submittedAt?.toISOString() ?? null,
      owner, missingCount: approvalMissing(c).length, url: `/api/content/${SLUG_OF[c.type]}/${r.id}`,
      zhPublished: c.i18n.some((x) => x.lang === "zh_CN" && x.reviewStatus === "published" && x.sourceChangedAt === null && !!x.title.trim()),
    });
  }
  const listings = await db.listing.findMany({
    // pending listings + published / hidden listings whose imported data must be reviewed again (broker edits after review)
    where: { OR: [{ status: "pending" }, { importReview: "REQUIRED", status: { in: ["approved", "hidden"] } }] }, orderBy: [{ submittedAt: "asc" }, { id: "asc" }], take: 200,
    select: { id: true, listingNo: true, status: true, submittedAt: true, officeId: true, importReview: true, office: { select: { name: true } }, i18n: { where: { lang: { in: ["ko", "zh_CN"] } }, select: { lang: true, title: true, reviewStatus: true, sourceChangedAt: true } } },
  });
  for (const l of listings)
    items.push({
      type: "LISTING", id: l.id, ref: l.listingNo, titleKo: l.i18n.find((x) => x.lang === "ko")?.title ?? null, status: l.status, submittedAt: l.submittedAt?.toISOString() ?? null,
      owner: { kind: "OFFICE", id: l.officeId, name: l.office.name }, missingCount: -1, url: `/api/listings/${l.id}`, needsImportReview: l.importReview === "REQUIRED",
      zhPublished: l.i18n.some((x) => x.lang === "zh_CN" && x.reviewStatus === "published" && x.sourceChangedAt === null && !!x.title.trim()),
    });
  items.sort((a, b) => (a.submittedAt ?? "").localeCompare(b.submittedAt ?? ""));
  const counts = Object.fromEntries([...CONTENT_TYPES, "LISTING"].map((t) => [t, items.filter((i) => i.type === t).length]));
  return { items, counts };
}
