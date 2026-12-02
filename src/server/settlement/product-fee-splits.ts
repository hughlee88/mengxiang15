/**
 * Commerce fee splits (HANDOFF 3.6 B): per product (shop item / travel product / partner ad) and per-category
 * default templates. Both are versioned and immutable; changing = new version. The supplier's share is the
 * computed remainder (never a row). Only ADMIN writes; suppliers read their own products; STORE never.
 *
 * Price vs. FIXED rows: "Σ(PCT at price) + Σ FIXED ≤ price" is enforced on WRITE only (putProductSplit).
 * Reads never throw: a stored version that no longer fits the current price is returned with
 * `warnings: ["FEE_SPLIT_EXCEEDS_PRICE"]` and `supplierRemainder.exceedsPrice: true` (amount clamped to 0).
 * Any code that changes a product's price MUST call `checkProductFeeSplitAgainstPrice` and surface its warnings.
 */
import { moneyToApi } from "@/lib/money";
import { writeAudit } from "../audit";
import { ApiError, forbidden, notFound } from "../errors";
import { Prisma, type Db, type Role, type Tx } from "../db";
import { AccountKind, FeeSplitOwnerType, FeeTemplateCategory } from "../db/generated/enums";
import { canReadProductFeeSplit, type Actor, type CommerceOwner } from "../rbac/ownership";
import { can } from "../rbac/permissions";
import { productSplitPutSchema } from "./schemas";
import { loadPartyTypes } from "./party-types";
import {
  assertEffectiveFromNotPast,
  computeSupplierRemainder,
  FEE_SPLIT_EXCEEDS_PRICE,
  TEMPLATE_FIXED_EXCEEDS_PRICE,
  validateProductSplitRows,
  type PartyTypeMap,
  type ProductSplitRowInput,
} from "./validate";

type DbLike = Db | Tx;
type AuditActor = { id: string; role: Role };

/** Which template a new product starts from. */
export const OWNER_TEMPLATE_CATEGORY: Record<FeeSplitOwnerType, FeeTemplateCategory> = {
  [FeeSplitOwnerType.SHOP_ITEM]: FeeTemplateCategory.SHOP,
  [FeeSplitOwnerType.TRAVEL_PRODUCT]: FeeTemplateCategory.TRAVEL,
  [FeeSplitOwnerType.PARTNER]: FeeTemplateCategory.AD,
};

export function parseOwnerType(s: string): FeeSplitOwnerType {
  const v = s.toUpperCase().replace(/-/g, "_");
  if (!(Object.values(FeeSplitOwnerType) as string[]).includes(v)) throw notFound();
  return v as FeeSplitOwnerType;
}

export function parseTemplateCategory(s: string): FeeTemplateCategory {
  const v = s.toUpperCase();
  if (!(Object.values(FeeTemplateCategory) as string[]).includes(v)) throw notFound();
  return v as FeeTemplateCategory;
}

// ───────────────────────────── shared row helpers ─────────────────────────────

interface StoredRow {
  partyTypeId: string;
  accountKind: AccountKind | null;
  accountId: string | null;
  mode: ProductSplitRowInput["mode"];
  valueBp: number | null;
  amountWon: bigint | null;
}

function rowView(r: StoredRow, parties: PartyTypeMap, full: boolean) {
  const p = parties.get(r.partyTypeId);
  return {
    partyTypeId: r.partyTypeId,
    partyCode: p?.code ?? null,
    partyNameKo: p?.nameKo ?? null,
    mode: r.mode,
    valueBp: r.valueBp,
    amountWon: moneyToApi(r.amountWon),
    // payee accounts are internal: ADMIN only
    ...(full ? { accountKind: r.accountKind, accountId: r.accountId } : {}),
  };
}

/** Read path: never throws (stored rows were validated on write; the price may have changed since). */
function remainderView(rows: readonly StoredRow[], price: bigint | null) {
  const s = computeSupplierRemainder(rows, price);
  return { pctBp: s.pctBp, fixedTotal: moneyToApi(s.fixedTotal), amountAtPrice: moneyToApi(s.amountAtPrice), exceedsPrice: s.exceedsPrice };
}

const ACCOUNT_TABLE: Record<AccountKind, (db: DbLike, id: string) => Promise<unknown>> = {
  [AccountKind.OFFICE]: (db, id) => db.brokerOffice.findUnique({ where: { id }, select: { id: true } }),
  [AccountKind.STORE]: (db, id) => db.store.findUnique({ where: { id }, select: { id: true } }),
  [AccountKind.USER]: (db, id) => db.user.findUnique({ where: { id }, select: { id: true } }),
  [AccountKind.AGENCY]: (db, id) => db.agency.findUnique({ where: { id }, select: { id: true } }),
  [AccountKind.PARTNER]: (db, id) => db.partner.findUnique({ where: { id }, select: { id: true } }),
};

async function assertAccountsExist(db: DbLike, rows: readonly StoredRow[]) {
  for (const [i, r] of rows.entries()) {
    if (r.accountKind && r.accountId && !(await ACCOUNT_TABLE[r.accountKind](db, r.accountId))) {
      throw new ApiError(400, "ACCOUNT_NOT_FOUND", "대상 계정을 찾을 수 없습니다.", { row: i, accountKind: r.accountKind, accountId: r.accountId });
    }
  }
}

function rowCreateData(rows: readonly StoredRow[]) {
  return rows.map((r, i) => ({ partyTypeId: r.partyTypeId, accountKind: r.accountKind, accountId: r.accountId, mode: r.mode, valueBp: r.valueBp, amountWon: r.amountWon, sort: i }));
}

// ───────────────────────────── templates ─────────────────────────────

const tplInclude = { rows: { orderBy: { sort: "asc" } } } satisfies Prisma.FeeSplitTemplateInclude;

export async function getTemplateAt(db: DbLike, category: FeeTemplateCategory, at = new Date()) {
  return db.feeSplitTemplate.findFirst({ where: { category, effectiveFrom: { lte: at } }, orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }], include: tplInclude });
}

type TemplateFull = Prisma.FeeSplitTemplateGetPayload<{ include: typeof tplInclude }>;

function serializeTemplate(t: TemplateFull, parties: PartyTypeMap) {
  return {
    id: t.id, category: t.category, version: t.version, effectiveFrom: t.effectiveFrom.toISOString(), changedBy: t.changedBy, reason: t.reason,
    createdAt: t.createdAt.toISOString(), rows: t.rows.map((r) => rowView(r, parties, true)), supplierRemainder: remainderView(t.rows, null),
  };
}

export async function templateOverview(db: Db, category: FeeTemplateCategory) {
  const parties = await loadPartyTypes(db);
  const [current, versions] = await Promise.all([
    getTemplateAt(db, category),
    db.feeSplitTemplate.findMany({ where: { category }, orderBy: { version: "desc" }, select: { id: true, version: true, effectiveFrom: true, changedBy: true, reason: true, createdAt: true } }),
  ]);
  return {
    category,
    current: current ? serializeTemplate(current, parties) : null,
    versions: versions.map((v) => ({ ...v, effectiveFrom: v.effectiveFrom.toISOString(), createdAt: v.createdAt.toISOString() })),
  };
}

/** PUT /api/admin/fee-templates/:category { rows, reason, effectiveFrom? } → new template version (ADMIN). */
export async function putTemplate(db: Db, category: FeeTemplateCategory, body: unknown, actor: AuditActor, ip?: string) {
  if (!can(actor.role, "feerules:write")) throw forbidden();
  const b = productSplitPutSchema.parse(body);
  const effectiveFrom = b.effectiveFrom ? new Date(b.effectiveFrom) : new Date();
  assertEffectiveFromNotPast(effectiveFrom);
  const parties = await loadPartyTypes(db);
  const { rows } = validateProductSplitRows(b.rows, parties, null);
  await assertAccountsExist(db, rows);
  const created = await db.$transaction(
    async (tx) => {
      const prev = await tx.feeSplitTemplate.findFirst({ where: { category }, orderBy: { version: "desc" }, include: tplInclude });
      const t = await tx.feeSplitTemplate.create({
        data: { category, version: (prev?.version ?? 0) + 1, effectiveFrom, changedBy: actor.id, reason: b.reason, rows: { create: rowCreateData(rows) } },
        include: tplInclude,
      });
      return { prev, t };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
  const out = serializeTemplate(created.t, parties);
  await writeAudit(db, { actor, action: "feeTemplate.version.create", targetType: "fee_split_template", targetId: created.t.id, before: created.prev ? serializeTemplate(created.prev, parties) : null, after: out, ip });
  return out;
}

// ───────────────────────────── product splits ─────────────────────────────

const verInclude = { rows: { orderBy: { sort: "asc" } } } satisfies Prisma.ProductFeeSplitVersionInclude;
type ProductVersionFull = Prisma.ProductFeeSplitVersionGetPayload<{ include: typeof verInclude }>;

/** The product (owner) with its price and supplier links. 404 when it does not exist. */
export async function loadCommerceOwner(db: DbLike, ownerType: FeeSplitOwnerType, ownerId: string): Promise<CommerceOwner & { price: bigint | null }> {
  switch (ownerType) {
    case FeeSplitOwnerType.SHOP_ITEM: {
      const it = await db.shopItem.findUnique({ where: { id: ownerId }, select: { price: true, sellerType: true, sellerId: true } });
      if (!it) throw notFound();
      return { ownerType, ownerId, price: it.price, sellerType: it.sellerType, sellerId: it.sellerId };
    }
    case FeeSplitOwnerType.TRAVEL_PRODUCT: {
      const tp = await db.travelProduct.findUnique({ where: { id: ownerId }, select: { price: true, agencyId: true } });
      if (!tp) throw notFound();
      return { ownerType, ownerId, price: tp.price, agencyId: tp.agencyId };
    }
    case FeeSplitOwnerType.PARTNER: {
      const p = await db.partner.findUnique({ where: { id: ownerId }, select: { id: true } });
      if (!p) throw notFound();
      // ads have no unit price (monthly fixed fees etc.) → only the Σ% ≤ 100% check applies
      return { ownerType, ownerId, price: null };
    }
  }
}

export async function getProductSplitAt(db: DbLike, ownerType: FeeSplitOwnerType, ownerId: string, at = new Date()) {
  return db.productFeeSplitVersion.findFirst({ where: { ownerType, ownerId, effectiveFrom: { lte: at } }, orderBy: [{ effectiveFrom: "desc" }, { version: "desc" }], include: verInclude });
}

function serializeProductVersion(v: ProductVersionFull, parties: PartyTypeMap, price: bigint | null, full: boolean) {
  const supplierRemainder = remainderView(v.rows, price);
  return {
    id: v.id, version: v.version, effectiveFrom: v.effectiveFrom.toISOString(), reason: v.reason, createdAt: v.createdAt.toISOString(),
    ...(full ? { changedBy: v.changedBy, templateVersionId: v.templateVersionId } : {}),
    rows: v.rows.map((r) => rowView(r, parties, full)),
    supplierRemainder,
    warnings: supplierRemainder.exceedsPrice ? [FEE_SPLIT_EXCEEDS_PRICE] : [],
  };
}

/** GET /api/products/:ownerType/:ownerId/fee-split — ADMIN, or the owning supplier (read-only, no accounts). */
export async function productSplitOverview(db: Db, actor: Actor, ownerType: FeeSplitOwnerType, ownerId: string) {
  const isAdminReader = can(actor.role, "feesplit:read");
  if (!isAdminReader && !can(actor.role, "feesplit:read_own")) throw forbidden();
  const owner = await loadCommerceOwner(db, ownerType, ownerId);
  if (!canReadProductFeeSplit(actor, owner)) throw notFound(); // do not confirm foreign product ids
  const parties = await loadPartyTypes(db);
  const [current, versions] = await Promise.all([
    getProductSplitAt(db, ownerType, ownerId),
    isAdminReader ? db.productFeeSplitVersion.findMany({ where: { ownerType, ownerId }, orderBy: { version: "desc" }, include: verInclude }) : Promise.resolve([]),
  ]);
  const cur = current ? serializeProductVersion(current, parties, owner.price, isAdminReader) : null;
  return {
    ownerType, ownerId, price: moneyToApi(owner.price),
    warnings: cur?.warnings ?? [],
    current: cur,
    ...(isAdminReader ? { versions: versions.map((v) => serializeProductVersion(v, parties, owner.price, true)) } : {}),
  };
}

async function insertProductVersion(
  tx: Tx,
  ownerType: FeeSplitOwnerType,
  ownerId: string,
  rows: readonly StoredRow[],
  meta: { changedBy: string | null; reason: string; effectiveFrom: Date; templateVersionId?: string | null },
) {
  const prev = await tx.productFeeSplitVersion.findFirst({ where: { ownerType, ownerId }, orderBy: { version: "desc" }, include: verInclude });
  const v = await tx.productFeeSplitVersion.create({
    data: { ownerType, ownerId, version: (prev?.version ?? 0) + 1, effectiveFrom: meta.effectiveFrom, changedBy: meta.changedBy, reason: meta.reason, templateVersionId: meta.templateVersionId ?? null, rows: { create: rowCreateData(rows) } },
    include: verInclude,
  });
  return { prev, v };
}

/** PUT /api/products/:ownerType/:ownerId/fee-split { rows, reason, effectiveFrom? } — ADMIN only, new version. */
export async function putProductSplit(db: Db, actor: AuditActor, ownerType: FeeSplitOwnerType, ownerId: string, body: unknown, ip?: string) {
  if (!can(actor.role, "feesplit:write")) throw forbidden();
  const b = productSplitPutSchema.parse(body);
  const effectiveFrom = b.effectiveFrom ? new Date(b.effectiveFrom) : new Date();
  assertEffectiveFromNotPast(effectiveFrom);
  const owner = await loadCommerceOwner(db, ownerType, ownerId);
  const parties = await loadPartyTypes(db);
  const { rows } = validateProductSplitRows(b.rows, parties, owner.price);
  await assertAccountsExist(db, rows);
  const { prev, v } = await db.$transaction(
    (tx) => insertProductVersion(tx, ownerType, ownerId, rows, { changedBy: actor.id, reason: b.reason, effectiveFrom }),
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
  const out = serializeProductVersion(v, parties, owner.price, true);
  await writeAudit(db, {
    actor, action: "productFeeSplit.version.create", targetType: "product_fee_split", targetId: `${ownerType}:${ownerId}`,
    before: prev ? serializeProductVersion(prev, parties, owner.price, true) : null, after: out, ip,
  });
  return out;
}

/**
 * On product creation: copy the category's current template as the product's version 1. Call inside the
 * product-creation transaction. No-op (returns the existing version) if the product already has a split.
 *
 * Never blocks product creation because of the price (audit W2): if the template's FIXED amounts (+ PCT) exceed
 * the product price, the template is copied AS-IS and `warnings: ["TEMPLATE_FIXED_EXCEEDS_PRICE"]` is returned
 * (also recorded in the version reason and the audit log). The fee-split GET keeps flagging it
 * (FEE_SPLIT_EXCEEDS_PRICE) until the operator saves a fitting version. Structural errors (unknown party, Σ% > 100%)
 * still throw.
 */
export async function initProductFeeSplitFromTemplate(
  tx: Tx,
  ownerType: FeeSplitOwnerType,
  ownerId: string,
  actor: AuditActor | null,
): Promise<{ version: ProductVersionFull; warnings: string[] }> {
  const owner = await loadCommerceOwner(tx, ownerType, ownerId);
  const existing = await getProductSplitAt(tx, ownerType, ownerId, new Date(8.64e15));
  if (existing) return { version: existing, warnings: computeSupplierRemainder(existing.rows, owner.price).exceedsPrice ? [FEE_SPLIT_EXCEEDS_PRICE] : [] };
  const category = OWNER_TEMPLATE_CATEGORY[ownerType];
  const tpl = await getTemplateAt(tx, category);
  if (!tpl) throw new ApiError(500, "TEMPLATE_MISSING", `수수료 배분 기본 템플릿이 없습니다: ${category}`);
  const parties = await loadPartyTypes(tx);
  // template rows may reference since-deactivated types → those rows are dropped (operator can re-add)
  const usable = tpl.rows.filter((r) => parties.get(r.partyTypeId)?.active);
  // structure only (price = null); the price fit is a warning here, not an error
  const { rows } = validateProductSplitRows(usable, parties, null);
  const warnings = computeSupplierRemainder(rows, owner.price).exceedsPrice ? [TEMPLATE_FIXED_EXCEEDS_PRICE] : [];
  const reason = `기본 템플릿 복사 (${category} v${tpl.version})${warnings.length ? " — 정액이 판매가를 넘음, 운영자 검토 필요" : ""}`;
  const { v } = await insertProductVersion(tx, ownerType, ownerId, rows, {
    changedBy: actor?.id ?? null, reason, effectiveFrom: new Date(), templateVersionId: tpl.id,
  });
  await writeAudit(tx, {
    actor, action: "productFeeSplit.init", targetType: "product_fee_split", targetId: `${ownerType}:${ownerId}`,
    after: { versionId: v.id, templateVersionId: tpl.id, price: moneyToApi(owner.price), warnings },
  });
  return { version: v, warnings };
}

/**
 * MUST be called by every path that changes a product's price (shop item / travel product update — not built yet),
 * before or inside the same transaction, with the NEW price. Does not throw and does not block the price change:
 * returns `warnings: ["FEE_SPLIT_EXCEEDS_PRICE"]` when the split in force — or any already-scheduled future
 * version — would give the supplier a negative share at `newPrice`. The caller returns these warnings to the
 * operator (and should write them to the audit log) so a fitting split version gets saved.
 * Ads (PARTNER) have no unit price → always no warning.
 */
export async function checkProductFeeSplitAgainstPrice(db: DbLike, ownerType: FeeSplitOwnerType, ownerId: string, newPrice: bigint | null, at = new Date()) {
  const current = await getProductSplitAt(db, ownerType, ownerId, at);
  const future = await db.productFeeSplitVersion.findMany({ where: { ownerType, ownerId, effectiveFrom: { gt: at } }, orderBy: [{ effectiveFrom: "asc" }, { version: "asc" }], include: verInclude });
  const checked = [...(current ? [current] : []), ...future].map((v) => {
    const s = computeSupplierRemainder(v.rows, newPrice);
    return { versionId: v.id, version: v.version, effectiveFrom: v.effectiveFrom.toISOString(), exceedsPrice: s.exceedsPrice, amountAtPrice: moneyToApi(s.amountAtPrice) };
  });
  return { warnings: checked.some((c) => c.exceedsPrice) ? [FEE_SPLIT_EXCEEDS_PRICE] : [], versions: checked };
}

/**
 * JSON copy of a product split version for orders.fee_split_snapshot (rows + party types + VAT rate at order time).
 * The order's per-party amounts (order_splits) are computed from this snapshot (src/server/commerce).
 */
export async function buildProductFeeSplitSnapshot(db: DbLike, v: ProductVersionFull, vatBp: number) {
  const parties = await db.partyType.findMany({ where: { id: { in: [...new Set(v.rows.map((r) => r.partyTypeId))] } } });
  return {
    snapshotAt: new Date().toISOString(),
    versionId: v.id, ownerType: v.ownerType, ownerId: v.ownerId, version: v.version, effectiveFrom: v.effectiveFrom.toISOString(),
    vatBp,
    rows: v.rows.map((r) => ({ partyTypeId: r.partyTypeId, accountKind: r.accountKind, accountId: r.accountId, mode: r.mode, valueBp: r.valueBp, amountWon: moneyToApi(r.amountWon) })),
    partyTypes: Object.fromEntries(parties.map((p) => [p.id, { code: p.code, nameKo: p.nameKo, resolver: p.resolver, vatOnFee: p.vatOnFee }])),
  };
}
