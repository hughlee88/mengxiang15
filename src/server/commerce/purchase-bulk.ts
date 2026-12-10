/**
 * 매입가 일괄 입력 (owner decision 2026-12-10) — ADMIN only (action supplier:manage).
 *
 * Legacy platform-sold shop items (sellerType PLATFORM) without purchase info ('매입가 미입력': no source or no cost)
 * are listed; the admin picks 매입처 (a supplier or 플랫폼 자체 재고) and enters 매입가 per row and saves many at once.
 *
 *  · Every row is validated with the SAME rules as the shop item editor (content/service.ts resolvePurchase): an
 *    existing supplier (a newly chosen one must be active), OWN_STOCK has no supplier, cost ≥ 0, price > 0 with a cost.
 *    Here source and cost are both required (the point of the screen is to complete the purchase info).
 *  · Only items still missing purchase info can be saved here (409-style row error ITEM_HAS_PURCHASE_INFO otherwise —
 *    change existing costs in the item editor). Each row carries the item's updatedAt (optimistic lock).
 *  · ALL-OR-NOTHING: if any row is invalid, nothing is saved and the response lists every row error (400
 *    BULK_INVALID, details.rows[] = { index, itemId, code, message }). Otherwise one transaction updates all items.
 *  · Each item change is audited (content.edit.purchase_bulk, before / after of the three purchase fields).
 *  · Only shop_items are written. Orders keep the source / supplier / cost frozen at order time (DB trigger) — orders
 *    placed before the cost was entered stay '매입가 미입력' in settlement.
 */
import { z } from "zod";
import { moneyToApi } from "@/lib/money";
import { writeAudit } from "../audit";
import { ApiError, forbidden } from "../errors";
import { Prisma, type Db } from "../db";
import { can } from "../rbac/permissions";
import type { Actor } from "../rbac/ownership";
import { zMoney } from "../listings/validate";
import { resolvePurchase } from "../content/service";

/** most rows one request may save (one screen of legacy items) */
export const PURCHASE_BULK_MAX_ROWS = 200;

const missingWhere = { sellerType: "PLATFORM", OR: [{ purchaseSource: null }, { unitCost: null }] } satisfies Prisma.ShopItemWhereInput;

function assertManager(actor: Actor) {
  if (!can(actor.role, "supplier:manage")) throw forbidden();
}

/** GET /api/admin/shop-suppliers/purchase-costs — platform items without purchase info (+ suppliers to choose from) */
export async function listItemsWithoutCost(db: Db, actor: Actor) {
  assertManager(actor);
  const items = await db.shopItem.findMany({
    where: missingWhere,
    select: { id: true, cat: true, status: true, price: true, stock: true, purchaseSource: true, shopSupplierId: true, unitCost: true, updatedAt: true },
    orderBy: [{ status: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    take: 1000,
  });
  const titles = new Map(
    (await db.contentI18n.findMany({ where: { ownerType: "SHOP_ITEM", ownerId: { in: items.map((i) => i.id) }, lang: "ko" }, select: { ownerId: true, title: true } })).map((t) => [t.ownerId, t.title]),
  );
  const suppliers = await db.shopSupplier.findMany({ select: { id: true, name: true, active: true }, orderBy: [{ active: "desc" }, { name: "asc" }, { id: "asc" }], take: 500 });
  return {
    items: items.map((i) => ({
      id: i.id, title: titles.get(i.id) ?? "", cat: i.cat, status: i.status, price: moneyToApi(i.price), stock: i.stock,
      purchaseSource: i.purchaseSource, shopSupplierId: i.shopSupplierId, unitCost: moneyToApi(i.unitCost), updatedAt: i.updatedAt.toISOString(),
    })),
    suppliers,
  };
}

const rowSchema = z
  .object({
    itemId: z.string().min(1).max(40),
    purchaseSource: z.enum(["SUPPLIER", "OWN_STOCK"]),
    shopSupplierId: z.string().max(40).nullable().optional(),
    unitCost: zMoney,
    /** the item's updatedAt as listed (optimistic lock) */
    updatedAt: z.iso.datetime({ offset: true }),
  })
  .strict();
export const purchaseBulkSchema = z.object({ rows: z.array(rowSchema).min(1).max(PURCHASE_BULK_MAX_ROWS) }).strict();

type RowError = { index: number; itemId: string; code: string; message: string };

/** POST /api/admin/shop-suppliers/purchase-costs {rows: [{itemId, purchaseSource, shopSupplierId?, unitCost, updatedAt}]} */
export async function bulkSetPurchaseCosts(db: Db, actor: Actor, body: unknown, ip?: string) {
  assertManager(actor);
  const b = purchaseBulkSchema.parse(body);
  const ids = b.rows.map((r) => r.itemId);
  const items = new Map((await db.shopItem.findMany({ where: { id: { in: ids } }, select: { id: true, sellerType: true, price: true, purchaseSource: true, shopSupplierId: true, unitCost: true, updatedAt: true } })).map((i) => [i.id, i]));
  const errors: RowError[] = [];
  const plan: { itemId: string; updatedAt: Date; before: Record<string, unknown>; data: { purchaseSource: "SUPPLIER" | "OWN_STOCK"; shopSupplierId: string | null; unitCost: bigint }; warnings: string[] }[] = [];
  const seen = new Set<string>();
  for (const [index, r] of b.rows.entries()) {
    const err = (code: string, message: string) => errors.push({ index, itemId: r.itemId, code, message });
    if (seen.has(r.itemId)) {
      err("DUPLICATE_ITEM", "같은 상품이 두 번 들어 있습니다.");
      continue;
    }
    seen.add(r.itemId);
    const it = items.get(r.itemId);
    if (!it) {
      err("ITEM_NOT_FOUND", "상품을 찾을 수 없습니다.");
      continue;
    }
    if (it.sellerType !== "PLATFORM") {
      err("PURCHASE_NOT_FOR_SELLER", "직접 판매자 상품에는 매입가를 넣지 않습니다.");
      continue;
    }
    if (it.purchaseSource !== null && it.unitCost !== null) {
      err("ITEM_HAS_PURCHASE_INFO", "이미 매입처·매입가가 있는 상품입니다. 바꾸려면 상품 편집 화면을 쓰세요.");
      continue;
    }
    if (it.updatedAt.toISOString() !== new Date(r.updatedAt).toISOString()) {
      err("STATUS_CHANGED", "목록을 연 뒤 다른 사람이 이 상품을 수정했습니다. 새로고침 후 다시 입력하세요.");
      continue;
    }
    if (r.unitCost === null) {
      err("UNIT_COST_REQUIRED", "매입가를 입력하세요.");
      continue;
    }
    try {
      const cur = { purchaseSource: it.purchaseSource, shopSupplierId: it.shopSupplierId, unitCost: it.unitCost };
      const pr = await resolvePurchase(db, "PLATFORM", { purchaseSource: r.purchaseSource, shopSupplierId: r.shopSupplierId ?? null, unitCost: r.unitCost }, cur, it.price);
      plan.push({ itemId: it.id, updatedAt: it.updatedAt, before: cur, data: pr.data as (typeof plan)[number]["data"], warnings: pr.warnings });
    } catch (e) {
      if (e instanceof ApiError) err(e.code, e.message);
      else throw e;
    }
  }
  if (errors.length)
    throw new ApiError(400, "BULK_INVALID", `${errors.length}개 행에 문제가 있어 아무것도 저장하지 않았습니다. 표시된 행을 고친 뒤 다시 저장하세요.`, { rows: errors });

  await db.$transaction(async (tx) => {
    for (const p of plan) {
      const u = await tx.shopItem.updateMany({ where: { id: p.itemId, updatedAt: p.updatedAt }, data: { ...p.data, updatedBy: actor.id } });
      if (u.count !== 1)
        throw new ApiError(409, "STATUS_CHANGED", "저장하는 동안 다른 사람이 상품을 수정했습니다. 아무것도 저장하지 않았습니다. 새로고침 후 다시 시도하세요.", { itemId: p.itemId });
      await writeAudit(tx, { actor, action: "content.edit.purchase_bulk", targetType: "SHOP_ITEM", targetId: p.itemId, before: p.before, after: p.data, ip });
    }
  });
  return {
    saved: plan.length,
    items: plan.map((p) => ({ itemId: p.itemId, purchaseSource: p.data.purchaseSource, shopSupplierId: p.data.shopSupplierId, unitCost: moneyToApi(p.data.unitCost), warnings: p.warnings })),
  };
}
