/**
 * 호실 (properties): one row per physical unit, shared by ALL broker offices (owner decision 2026-12-04). Listings link
 * to it (listings.property_id) so a re-listed unit can reuse its media and fixed data (src/server/listings/import.ts).
 *
 * Visibility of a unit's listing history (owner decision): every broker office sees listings that were approved at
 * least once (first_approved_at not null — they were public), plus its own office's listings (drafts included).
 * Other offices' never-approved drafts are never shown. ADMIN sees everything.
 */
import { randomBytes } from "node:crypto";
import { cleanPropertyInput, parsePropertyNo, parsePropertyText, propertyDisplay, propertyKeys, propertySearchTokens, type PropertyAddressInput } from "@/lib/property-key";
import { moneyToApi } from "@/lib/money";
import { ApiError, forbidden, notFound } from "../errors";
import { getDb, Prisma, type Property, type Tx } from "../db";
import { can } from "../rbac/permissions";
import type { Actor } from "../rbac/ownership";

export type PropertyRow = Property;

/** Prisma `where` for listings whose history entry `actor` may see. */
export function historyVisibleWhere(actor: Actor): Prisma.ListingWhereInput {
  if (actor.role === "ADMIN") return {};
  if (actor.role === "BROKER") return { OR: [{ firstApprovedAt: { not: null } }, { officeId: actor.officeId ?? "__none__" }] };
  return { id: "__none__" };
}

/** Prisma `where` for listings that may be imported into a listing of `targetOfficeId` (approved once, or same office). */
export function importableSourceWhere(targetOfficeId: string): Prisma.ListingWhereInput {
  return { OR: [{ firstApprovedAt: { not: null } }, { officeId: targetOfficeId }] };
}

export function isImportableSource(src: { firstApprovedAt: Date | null; officeId: string }, targetOfficeId: string): boolean {
  return src.firstApprovedAt !== null || src.officeId === targetOfficeId;
}

export function propertyOf(p: Property) {
  return {
    id: p.id,
    /** 호실 번호 (P-00001), immutable — staff only */
    propertyNo: p.propertyNo,
    display: propertyDisplay(p),
    sido: p.sido,
    sigungu: p.sigungu,
    addrBase: p.addrBase,
    buildingName: p.buildingName,
    dong: p.dong,
    ho: p.ho,
    buildingKey: p.buildingKey,
    /** building (/동) label without the unit, for grouping */
    buildingLabel: propertyDisplay({ ...p, ho: null }),
    masterListingId: p.masterListingId,
    createdAt: p.createdAt.toISOString(),
  };
}

/** Finds the unit by its normalized key or creates it (idempotent, race-safe via ON CONFLICT). */
export async function findOrCreateProperty(tx: Tx, actorId: string, input: PropertyAddressInput): Promise<Property> {
  const clean = cleanPropertyInput(input);
  const keys = propertyKeys(clean);
  if (!keys.parts.addr) throw new ApiError(400, "PROPERTY_ADDR_REQUIRED", "호실 주소(지번 또는 도로명)를 입력하세요.");
  const found = await tx.property.findUnique({ where: { normalizedKey: keys.normalizedKey } });
  if (found) return found;
  const id = "p" + randomBytes(10).toString("hex");
  await tx.$executeRaw`
    INSERT INTO properties (id, sido, sigungu, addr_base, building_name, dong, ho, normalized_key, building_key, created_by)
    VALUES (${id}, ${clean.sido}, ${clean.sigungu}, ${clean.addrBase}, ${clean.buildingName}, ${clean.dong}, ${clean.ho}, ${keys.normalizedKey}, ${keys.buildingKey}, ${actorId})
    ON CONFLICT (normalized_key) DO NOTHING`;
  return tx.property.findUniqueOrThrow({ where: { normalizedKey: keys.normalizedKey } });
}

function assertPropertyReader(actor: Actor) {
  if (!can(actor.role, "property:read")) throw forbidden();
}

const historySelect = {
  id: true, listingNo: true, sec: true, ptype: true, status: true, officeId: true, propertyId: true,
  createdAt: true, submittedAt: true, approvedAt: true, firstApprovedAt: true, hiddenAt: true, updatedAt: true,
  dealType: true, deposit: true, rent: true, sale: true, importedFromId: true, importScope: true,
  office: { select: { name: true } },
  i18n: { where: { lang: "zh_CN" as const }, select: { reviewStatus: true } },
  media: {
    where: { processStatus: "ready" as const, flag: null },
    select: { id: true, category: true, kind: true, thumbKey: true },
    orderBy: [{ category: "asc" as const }, { sort: "asc" as const }],
  },
} satisfies Prisma.ListingSelect;

type HistoryRow = Prisma.ListingGetPayload<{ select: typeof historySelect }>;

const recency = (l: Pick<HistoryRow, "approvedAt" | "firstApprovedAt" | "updatedAt">) => (l.approvedAt ?? l.firstApprovedAt ?? l.updatedAt).getTime();

function coverThumb(l: HistoryRow): string | null {
  const m = l.media.find((x) => x.category === "main" && x.thumbKey) ?? l.media.find((x) => x.category === "exterior" && x.thumbKey) ?? l.media.find((x) => x.kind === "photo" && x.thumbKey && x.category !== "defects");
  return m ? `/api/media/${m.id}?v=thumb` : null;
}

function historyItem(actor: Actor, l: HistoryRow, masterId: string | null) {
  return {
    listingId: l.id,
    listingNo: l.listingNo,
    sec: l.sec,
    ptype: l.ptype,
    officeId: l.officeId,
    officeName: l.office.name,
    ownOffice: actor.role === "BROKER" && actor.officeId === l.officeId,
    status: l.status,
    createdAt: l.createdAt.toISOString(),
    submittedAt: l.submittedAt?.toISOString() ?? null,
    firstApprovedAt: l.firstApprovedAt?.toISOString() ?? null,
    approvedAt: (l.approvedAt ?? l.firstApprovedAt)?.toISOString() ?? null,
    hiddenAt: l.hiddenAt?.toISOString() ?? null,
    updatedAt: l.updatedAt.toISOString(),
    dealType: l.dealType,
    deposit: moneyToApi(l.deposit),
    rent: moneyToApi(l.rent),
    sale: moneyToApi(l.sale),
    /** ready, unflagged photos/videos (what an import can copy) */
    mediaCount: l.media.length,
    hasPublishedZh: l.i18n.some((r) => r.reviewStatus === "published"),
    /** the unit's own record (latest approved listing) */
    isMaster: masterId === l.id,
    importedFromId: l.importedFromId,
    importScope: l.importScope,
    coverThumbUrl: coverThumb(l),
  };
}

function sortHistory<T extends HistoryRow>(rows: T[], masterIds: Set<string>): T[] {
  return [...rows].sort((a, b) => Number(masterIds.has(b.id)) - Number(masterIds.has(a.id)) || recency(b) - recency(a) || b.id.localeCompare(a.id));
}

/**
 * Search `where` for a staff query (P-number, or free text). OR of:
 *  - tokens: AND of normalized tokens (propertySearchTokens: 시·도 / 시·군·구 prefix dropped like the key builder,
 *    "601호" → "601", "101동" → "101"), each matched against normalizedKey / buildingKey or the text columns
 *  - parsed: the query split into address / building / 동 / 호 (parsePropertyText, as for a typed unit) and each
 *    non-empty part matched against its slot of normalizedKey ("모드니하우스601호" → building + ho)
 */
export function searchWhere(q: string): Prisma.PropertyWhereInput | null {
  const no = parsePropertyNo(q);
  if (no) return { propertyNo: no };
  const toks = propertySearchTokens(q).slice(0, 8);
  if (!toks.length) return null;
  const ci = (t: string) => ({ contains: t, mode: "insensitive" as const });
  const or: Prisma.PropertyWhereInput[] = [
    {
      AND: toks.map((t) => ({
        OR: [
          { normalizedKey: { contains: t } }, { buildingKey: { contains: t } },
          { sido: ci(t) }, { sigungu: ci(t) }, { addrBase: ci(t) }, { buildingName: ci(t) },
        ],
      })),
    },
  ];
  const parsed = parsePropertyText(q);
  const k = propertyKeys(parsed).parts;
  if (k.building && (k.ho || k.dong || k.addr)) {
    const and: Prisma.PropertyWhereInput[] = [{ normalizedKey: { contains: k.building } }];
    if (k.addr) and.push({ normalizedKey: { startsWith: `${k.addr}|` } });
    if (k.dong) and.push({ buildingKey: { endsWith: `|${k.dong}` } });
    if (k.ho) and.push({ normalizedKey: { endsWith: `|${k.ho}` } });
    or.push({ AND: and });
  }
  return or.length === 1 ? or[0]! : { OR: or };
}

/** GET /api/properties?q= — BROKER / ADMIN */
export async function searchProperties(actor: Actor, qRaw: string | undefined, take = 20) {
  assertPropertyReader(actor);
  const q = (qRaw ?? "").trim().slice(0, 100);
  const where = q ? searchWhere(q) : {};
  if (!where) return { items: [] };
  const db = getDb();
  const props = await db.property.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: Math.min(Math.max(take, 1), 50) });
  if (!props.length) return { items: [] };
  const vis = historyVisibleWhere(actor);
  const rows = await db.listing.findMany({ where: { AND: [vis, { propertyId: { in: props.map((p) => p.id) } }] }, select: historySelect });
  const buildingKeys = [...new Set(props.map((p) => p.buildingKey))];
  const unitsPerBuilding = await db.property.groupBy({ by: ["buildingKey"], where: { buildingKey: { in: buildingKeys } }, _count: { _all: true } });
  const unitCount = new Map(unitsPerBuilding.map((g) => [g.buildingKey, g._count._all]));
  const masterIds = new Set(props.map((p) => p.masterListingId).filter((x): x is string => !!x));
  const items = props.map((p) => {
    const ls = sortHistory(rows.filter((r) => r.propertyId === p.id), masterIds);
    const last = [...ls].sort((a, b) => recency(b) - recency(a))[0] ?? null;
    return {
      ...propertyOf(p),
      /** past listings of this unit visible to the caller */
      listingCount: ls.length,
      lastListing: last ? { listingId: last.id, listingNo: last.listingNo, status: last.status, date: new Date(recency(last)).toISOString(), officeName: last.office.name } : null,
      coverThumbUrl: ls.map(coverThumb).find(Boolean) ?? null,
      /** grouping: units of the same building (/동) */
      building: { buildingKey: p.buildingKey, buildingLabel: propertyDisplay({ ...p, ho: null }), unitCount: unitCount.get(p.buildingKey) ?? 1 },
    };
  });
  return { items };
}

/** GET /api/properties/:id — unit + visible listing history + other units of the building */
export async function getProperty(actor: Actor, id: string) {
  assertPropertyReader(actor);
  const db = getDb();
  const p = await db.property.findUnique({ where: { id } });
  if (!p) throw notFound();
  const vis = historyVisibleWhere(actor);
  const rows = await db.listing.findMany({ where: { AND: [vis, { propertyId: id }] }, select: historySelect });
  const masterIds = new Set(p.masterListingId ? [p.masterListingId] : []);
  const siblings = await db.property.findMany({ where: { buildingKey: p.buildingKey, id: { not: id } }, orderBy: [{ ho: "asc" }, { id: "asc" }], take: 100 });
  const sibCounts = siblings.length
    ? await db.listing.groupBy({ by: ["propertyId"], where: { AND: [vis, { propertyId: { in: siblings.map((s) => s.id) } }] }, _count: { _all: true } })
    : [];
  const sc = new Map(sibCounts.map((g) => [g.propertyId, g._count._all]));
  return {
    property: propertyOf(p),
    listings: sortHistory(rows, masterIds).map((l) => historyItem(actor, l, p.masterListingId)),
    otherUnits: siblings.map((s) => ({ id: s.id, propertyNo: s.propertyNo, dong: s.dong, ho: s.ho, display: propertyDisplay(s), masterListingId: s.masterListingId, listingCount: sc.get(s.id) ?? 0 })),
  };
}

/**
 * GET /api/listings/:id → propertySuggestions: earlier listings to import from ("이전 자료 불러오기").
 *  sameUnit     — other listings of this unit (master first, then most recent)
 *  sameBuilding — listings of OTHER units of the same building / 동 (UI emphasizes these when sameUnit is empty)
 * Only importable sources (approved at least once, or the target's own office). BROKER / ADMIN only.
 */
export async function propertySuggestions(actor: Actor, l: { id: string; officeId: string; propertyId: string | null }) {
  if (!l.propertyId || !can(actor.role, "property:read")) return null;
  const db = getDb();
  const p = await db.property.findUnique({ where: { id: l.propertyId } });
  if (!p) return null;
  const src = importableSourceWhere(l.officeId);
  const units = await db.property.findMany({ where: { buildingKey: p.buildingKey }, select: { id: true, dong: true, ho: true, propertyNo: true, masterListingId: true } });
  const unitOf = new Map(units.map((u) => [u.id, u]));
  const masterIds = new Set(units.map((u) => u.masterListingId).filter((x): x is string => !!x));
  const rows = await db.listing.findMany({ where: { AND: [src, historyVisibleWhere(actor), { id: { not: l.id } }, { propertyId: { in: units.map((u) => u.id) } }] }, select: historySelect, take: 200 });
  const item = (r: HistoryRow) => ({
    listingId: r.id,
    listingNo: r.listingNo,
    officeName: r.office.name,
    status: r.status,
    approvedAt: (r.approvedAt ?? r.firstApprovedAt)?.toISOString() ?? null,
    mediaCount: r.media.length,
    hasPublishedZh: r.i18n.some((x) => x.reviewStatus === "published"),
    isMaster: masterIds.has(r.id),
    ownOffice: r.officeId === l.officeId,
    coverThumbUrl: coverThumb(r),
  });
  const sorted = sortHistory(rows, masterIds);
  return {
    sameUnit: sorted.filter((r) => r.propertyId === p.id).slice(0, 20).map(item),
    sameBuilding: sorted
      .filter((r) => r.propertyId !== p.id)
      .slice(0, 20)
      .map((r) => {
        const u = unitOf.get(r.propertyId!)!;
        return { ...item(r), propertyId: u.id, propertyNo: u.propertyNo, unit: { dong: u.dong, ho: u.ho } };
      }),
  };
}
