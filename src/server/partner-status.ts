/**
 * 거래 중단 (business partner deactivation, owner decision 2026-12-10).
 *
 * Partners: 여행사 (agencies), 중개사무소 (broker_offices), 상품 공급자 (shop_suppliers). `active = false` means:
 *
 *  1. Staff accounts of the partner are suspended in the same transaction as the deactivation: AGENCY users of the
 *     agency, BROKER users of the office (status DISABLED + users.partner_suspended_at, all sessions deleted, audited
 *     `user.partner_suspend`). Shop suppliers have no login accounts (no user ↔ supplier link exists).
 *     Re-activating the partner restores ONLY accounts carrying the mark (`user.partner_restore`); accounts an ADMIN
 *     suspended separately keep status DISABLED. An ADMIN status change of an account clears the mark (src/server/users.ts).
 *     Broker accounts are restored up to the per-office account limit (setting account.maxBrokersPerOffice), oldest
 *     first; the rest stay suspended with the mark cleared (audited, reported to the caller).
 *  2. The partner's content disappears from every customer screen / public API while inactive — a query-time filter,
 *     no data is changed, so re-activation brings it back: office → its listings; agency → its tours and travel
 *     products; supplier → shop items bought from it (purchaseSource SUPPLIER). The fragments below are AND-ed into
 *     every public query; row checks (detail pages, inquiry targets, favorites, media) use the same fragments.
 */
import type { ContentType } from "@/lib/content-fields";
import { writeAudit } from "./audit";
import type { Db, Prisma, Tx } from "./db";
import { badRequest, forbidden, notFound } from "./errors";
import type { Actor } from "./rbac/ownership";
import { can } from "./rbac/permissions";
import { getSetting } from "./settings";

type DbLike = Db | Tx;

// ───────────────────────────── public visibility (query-time) ─────────────────────────────

/** listings of an active office only */
export const LISTING_PARTNER_ACTIVE: Prisma.ListingWhereInput = { office: { active: true } };

/** content whose partner (if any) is active. Partners (제휴 상점 ads) have no business-partner owner here. */
export function contentPartnerActiveWhere(type: ContentType): Record<string, unknown> {
  switch (type) {
    case "SHOP_ITEM":
      return { OR: [{ shopSupplierId: null }, { shopSupplier: { active: true } }] };
    case "TOUR":
    case "TRAVEL_PRODUCT":
      return { OR: [{ agencyId: null }, { agency: { active: true } }] };
    default:
      return {};
  }
}

/** customer-visible content rows: approved AND partner active (AND-ed with `extra`) */
export function publicContentWhere(type: ContentType, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { AND: [{ status: "approved" }, contentPartnerActiveWhere(type), extra] };
}

/** is this content row's partner active (true when it has none)? */
export async function contentPartnerActive(db: DbLike, type: ContentType, row: { shopSupplierId?: string | null; agencyId?: string | null }): Promise<boolean> {
  if (type === "SHOP_ITEM" && row.shopSupplierId)
    return (await db.shopSupplier.findUnique({ where: { id: row.shopSupplierId }, select: { active: true } }))?.active === true;
  if ((type === "TOUR" || type === "TRAVEL_PRODUCT") && row.agencyId)
    return (await db.agency.findUnique({ where: { id: row.agencyId }, select: { active: true } }))?.active === true;
  return true;
}

/** ids (of `ids`) whose partner is inactive — admin list badge '거래 중단으로 고객 화면에서 숨김' */
export async function contentHiddenByPartner(db: DbLike, type: ContentType, rows: { id: string; shopSupplierId?: string | null; agencyId?: string | null }[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (type === "SHOP_ITEM") {
    const ids = [...new Set(rows.map((r) => r.shopSupplierId).filter((x): x is string => !!x))];
    if (!ids.length) return out;
    const off = new Set((await db.shopSupplier.findMany({ where: { id: { in: ids }, active: false }, select: { id: true } })).map((s) => s.id));
    for (const r of rows) if (r.shopSupplierId && off.has(r.shopSupplierId)) out.add(r.id);
  } else if (type === "TOUR" || type === "TRAVEL_PRODUCT") {
    const ids = [...new Set(rows.map((r) => r.agencyId).filter((x): x is string => !!x))];
    if (!ids.length) return out;
    const off = new Set((await db.agency.findMany({ where: { id: { in: ids }, active: false }, select: { id: true } })).map((a) => a.id));
    for (const r of rows) if (r.agencyId && off.has(r.agencyId)) out.add(r.id);
  }
  return out;
}

// ───────────────────────────── staff accounts ─────────────────────────────

export type AccountPartnerKind = "agency" | "office";

const LINK = {
  agency: { role: "AGENCY", field: "agencyId" },
  office: { role: "BROKER", field: "officeId" },
} as const;

const userWhere = (kind: AccountPartnerKind, partnerId: string): Prisma.UserWhereInput => ({ role: LINK[kind].role, [LINK[kind].field]: partnerId });

/**
 * Suspend every ACTIVE staff account of the partner (inside the deactivation transaction): status DISABLED + mark,
 * sessions deleted, one audit row per account. Returns the suspended user ids.
 */
export async function suspendPartnerAccounts(tx: Tx, actor: Actor, kind: AccountPartnerKind, partnerId: string, ip: string | null | undefined, now = new Date()): Promise<string[]> {
  const users = await tx.user.findMany({ where: { ...userWhere(kind, partnerId), status: "ACTIVE" }, select: { id: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const ids = users.map((u) => u.id);
  if (!ids.length) return ids;
  await tx.user.updateMany({ where: { id: { in: ids }, status: "ACTIVE" }, data: { status: "DISABLED", partnerSuspendedAt: now } });
  await tx.session.deleteMany({ where: { userId: { in: ids } } });
  for (const id of ids)
    await writeAudit(tx, {
      actor, action: "user.partner_suspend", targetType: "user", targetId: id,
      before: { status: "ACTIVE" }, after: { status: "DISABLED", reason: `${kind}.deactivate`, partnerId, sessionsRevoked: true }, ip,
    });
  return ids;
}

/**
 * Restore the accounts suspended by this partner's deactivation (mark set, still DISABLED). Brokers: at most the
 * remaining per-office account limit, oldest first — the others stay DISABLED with the mark cleared (an ADMIN decides).
 */
export async function restorePartnerAccounts(tx: Tx, actor: Actor, kind: AccountPartnerKind, partnerId: string, ip: string | null | undefined): Promise<{ restored: string[]; notRestored: string[] }> {
  const users = await tx.user.findMany({
    where: { ...userWhere(kind, partnerId), status: "DISABLED", partnerSuspendedAt: { not: null } },
    select: { id: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  let restore = users.map((u) => u.id);
  let rest: string[] = [];
  if (kind === "office" && restore.length) {
    const limit = await getSetting(tx, "account.maxBrokersPerOffice");
    const active = await tx.user.count({ where: { ...userWhere(kind, partnerId), status: "ACTIVE" } });
    const room = Math.max(limit - active, 0);
    rest = restore.slice(room);
    restore = restore.slice(0, room);
  }
  if (restore.length) await tx.user.updateMany({ where: { id: { in: restore } }, data: { status: "ACTIVE", partnerSuspendedAt: null } });
  if (rest.length) await tx.user.updateMany({ where: { id: { in: rest } }, data: { partnerSuspendedAt: null } });
  for (const id of restore)
    await writeAudit(tx, { actor, action: "user.partner_restore", targetType: "user", targetId: id, before: { status: "DISABLED" }, after: { status: "ACTIVE", reason: `${kind}.activate`, partnerId }, ip });
  for (const id of rest)
    await writeAudit(tx, { actor, action: "user.partner_restore_skipped", targetType: "user", targetId: id, before: { status: "DISABLED" }, after: { status: "DISABLED", reason: "LIMIT_BROKERS", partnerId }, ip });
  return { restored: restore, notRestored: rest };
}

/** deactivation / re-activation side effects for a partner whose `active` flag changes (call inside the update tx) */
export async function applyPartnerActiveChange(tx: Tx, actor: Actor, kind: AccountPartnerKind, partnerId: string, before: boolean, after: boolean, ip: string | null | undefined) {
  if (before && !after) return { suspended: await suspendPartnerAccounts(tx, actor, kind, partnerId, ip), restored: [] as string[], notRestored: [] as string[] };
  if (!before && after) return { suspended: [] as string[], ...(await restorePartnerAccounts(tx, actor, kind, partnerId, ip)) };
  return { suspended: [] as string[], restored: [] as string[], notRestored: [] as string[] };
}

/** counts of the accounts suspended / restored by a 거래 중단 / 재개 (response hint for the admin screen) */
export function partnerChangeSummary(p: { suspended: string[]; restored: string[]; notRestored: string[] }) {
  return { suspended: p.suspended.length, restored: p.restored.length, notRestored: p.notRestored.length };
}

// ───────────────────────────── deactivation impact (confirmation dialog) ─────────────────────────────

export type PartnerKind = AccountPartnerKind | "supplier";

/**
 * GET /api/admin/partner-impact — what deactivating the partner does now: active staff accounts that will be suspended
 * and customer-visible (approved) items that will be hidden. Counts only (no PII).
 */
export async function partnerImpact(db: DbLike, kind: PartnerKind, id: string) {
  if (kind === "supplier") {
    const s = await db.shopSupplier.findUnique({ where: { id }, select: { active: true } });
    if (!s) return null;
    return { kind, active: s.active, accounts: 0, items: { shopItems: await db.shopItem.count({ where: { shopSupplierId: id, status: "approved" } }) } };
  }
  if (kind === "agency") {
    const a = await db.agency.findUnique({ where: { id }, select: { active: true } });
    if (!a) return null;
    const [accounts, tours, travelProducts] = await Promise.all([
      db.user.count({ where: { ...userWhere(kind, id), status: "ACTIVE" } }),
      db.tour.count({ where: { agencyId: id, status: "approved" } }),
      db.travelProduct.count({ where: { agencyId: id, status: "approved" } }),
    ]);
    return { kind, active: a.active, accounts, items: { tours, travelProducts } };
  }
  const o = await db.brokerOffice.findUnique({ where: { id }, select: { active: true } });
  if (!o) return null;
  const [accounts, listings] = await Promise.all([
    db.user.count({ where: { ...userWhere(kind, id), status: "ACTIVE" } }),
    db.listing.count({ where: { officeId: id, status: "approved" } }),
  ]);
  return { kind, active: o.active, accounts, items: { listings } };
}

const IMPACT_ACTION = { agency: "agency:manage", office: "office:manage", supplier: "supplier:manage" } as const;

/** GET /api/admin/partner-impact?kind=agency|office|supplier&id= — ADMIN (the partner's manage permission) */
export async function getPartnerImpact(db: DbLike, actor: Actor, q: { kind?: string | null; id?: string | null }) {
  const kind = q.kind as PartnerKind;
  if (!kind || !Object.hasOwn(IMPACT_ACTION, kind)) throw badRequest("KIND_INVALID", "kind는 agency, office, supplier 중 하나입니다.");
  if (!can(actor.role, IMPACT_ACTION[kind])) throw forbidden();
  if (!q.id || q.id.length > 40) throw badRequest("ID_REQUIRED", "id가 필요합니다.");
  const r = await partnerImpact(db, kind, q.id);
  if (!r) throw notFound();
  return r;
}
