/**
 * QR scan tracking (HANDOFF 2.3 / 5장 QR). The proxy sees `?s=<store code>` on a page request, redirects to the same URL
 * without `s`, and records the scan AFTER the response via `after()` (proxy runs in the Node.js runtime in Next 16),
 * so the redirect is not slowed by the DB write. Only ACTIVE stores are recorded; the same visitor + store is recorded
 * once per `scan.dedupe.minutes`. Customers who log in / register get their visitor's scans linked to their account.
 */
import { localizedName } from "@/lib/localized-name";
import { writeAudit } from "../audit";
import { getDb, type Db, type Tx } from "../db";
import { hashToken } from "../auth/session";
import { getSetting } from "../settings";
import { normalizeStoreCode } from "../stores/code";
import { hashIp } from "./ip";

type DbLike = Db | Tx;

/** format of the m15_vid cookie set by the proxy */
export const VISITOR_ID_RE = /^v[0-9a-f]{32}$/;

export function isVisitorId(v: string | null | undefined): v is string {
  return !!v && VISITOR_ID_RE.test(v);
}

export function newVisitorId(): string {
  return "v" + crypto.randomUUID().replace(/-/g, "");
}

/** The logged-in CUSTOMER behind a session token (staff sessions are ignored for attribution). */
export async function customerIdFromSessionToken(db: DbLike, token: string | null | undefined, now = new Date()): Promise<string | null> {
  if (!token || token.length > 100) return null;
  const s = await db.session.findUnique({ where: { tokenHash: hashToken(token) }, select: { expiresAt: true, user: { select: { id: true, role: true, status: true } } } });
  if (!s || s.expiresAt <= now || s.user.status !== "ACTIVE" || s.user.role !== "CUSTOMER") return null;
  return s.user.id;
}

export interface ScanInput {
  code: string | null | undefined;
  visitorId: string | null | undefined;
  /** raw session cookie value (optional) */
  sessionToken?: string | null;
  /** resolved customer id (tests / callers that already know it) */
  userId?: string | null;
  ip?: string | null;
  ua?: string | null;
  now?: Date;
}

export type ScanResult =
  | { recorded: true; scanId: string; storeId: string }
  | { recorded: false; reason: "BAD_CODE" | "BAD_VISITOR" | "STORE_INACTIVE" | "DEDUPED"; storeId?: string };

export async function recordScan(input: ScanInput, db: Db = getDb()): Promise<ScanResult> {
  const code = normalizeStoreCode(input.code);
  if (!code) return { recorded: false, reason: "BAD_CODE" };
  if (!isVisitorId(input.visitorId)) return { recorded: false, reason: "BAD_VISITOR" };
  const visitorId = input.visitorId;
  const now = input.now ?? new Date();
  const store = await db.store.findUnique({ where: { code }, select: { id: true, status: true } });
  if (!store || store.status !== "ACTIVE") return { recorded: false, reason: "STORE_INACTIVE", storeId: store?.id };
  const sessionUserId = input.userId !== undefined ? input.userId : await customerIdFromSessionToken(db, input.sessionToken, now);
  const dedupeMin = await getSetting(db, "scan.dedupe.minutes", now);
  return db.$transaction(async (tx) => {
    const visitor = await tx.visitor.upsert({
      where: { id: visitorId },
      create: { id: visitorId, userId: sessionUserId ?? null, firstSeenAt: now, lastSeenAt: now },
      update: { lastSeenAt: now, ...(sessionUserId ? { userId: sessionUserId } : {}) },
    });
    const userId = sessionUserId ?? visitor.userId ?? null;
    if (dedupeMin > 0) {
      const recent = await tx.scan.findFirst({
        where: { visitorId, storeId: store.id, scannedAt: { gte: new Date(now.getTime() - dedupeMin * 60_000) } },
        select: { id: true },
      });
      if (recent) return { recorded: false as const, reason: "DEDUPED" as const, storeId: store.id };
    }
    const scan = await tx.scan.create({
      data: { storeId: store.id, visitorId, userId, scannedAt: now, ipHash: hashIp(input.ip), ua: input.ua?.slice(0, 300) ?? null },
    });
    return { recorded: true as const, scanId: scan.id, storeId: store.id };
  });
}

/** Fire-and-forget wrapper for the proxy (never throws). */
export async function recordScanSafe(input: ScanInput): Promise<void> {
  try {
    await recordScan(input);
  } catch (e) {
    console.error("[scan] record failed", e instanceof Error ? e.message : e);
  }
}

/**
 * Called on customer login / register: the visitor (browser) now belongs to this customer. Earlier anonymous scans of
 * the visitor are linked to the user (scans already linked to someone keep their user). Future scans of this browser
 * get the user from the session (or from visitors.user_id after logout).
 *
 * Guest inquiries (and orders made from them) are linked too, so 我的 / mypage shows them — but ONLY those submitted
 * from this same browser (visitor cookie) AND with the same WeChat ID as the account. A WeChat ID alone never links
 * anything (anyone can type someone else's WeChat ID; privacy), and a guest inquiry of another person on a shared
 * browser (different WeChat ID) stays unlinked.
 */
export async function linkVisitorToUser(
  db: Db,
  visitorId: string | null | undefined,
  userId: string,
  now = new Date(),
  opts: { wechatId?: string | null } = {},
): Promise<number> {
  if (!isVisitorId(visitorId)) return 0;
  return db.$transaction(async (tx) => {
    await tx.visitor.upsert({ where: { id: visitorId }, create: { id: visitorId, userId, firstSeenAt: now, lastSeenAt: now }, update: { userId, lastSeenAt: now } });
    const r = await tx.scan.updateMany({ where: { visitorId, userId: null }, data: { userId } });
    if (opts.wechatId) await linkGuestInquiries(tx, visitorId, { id: userId, wechatId: opts.wechatId });
    return r.count;
  });
}

/** guest inquiries of this visitor with the account's WeChat ID (case-insensitive) → the account; returns linked inquiry ids */
export async function linkGuestInquiries(tx: Tx, visitorId: string, user: { id: string; wechatId: string }): Promise<string[]> {
  const rows = await tx.inquiry.findMany({
    where: { visitorId, userId: null, wechatId: { equals: user.wechatId.trim(), mode: "insensitive" } },
    select: { id: true },
  });
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  await tx.inquiry.updateMany({ where: { id: { in: ids }, userId: null }, data: { userId: user.id } });
  const orders = await tx.order.updateMany({ where: { inquiryId: { in: ids }, userId: null }, data: { userId: user.id } });
  await writeAudit(tx, {
    actor: { id: user.id, role: "CUSTOMER" }, action: "inquiry.link_guest", targetType: "user", targetId: user.id,
    after: { inquiryIds: ids, orders: orders.count, via: "visitor+wechatId" },
  });
  return ids;
}

export async function linkVisitorToUserSafe(visitorId: string | null | undefined, userId: string, wechatId?: string | null) {
  try {
    await linkVisitorToUser(getDb(), visitorId, userId, new Date(), { wechatId });
  } catch (e) {
    console.error("[scan] link visitor failed", e instanceof Error ? e.message : e);
  }
}

export interface StoreCandidate {
  id: string;
  code: string;
  /** display name in the customer language (storeDisplayName) */
  name: string;
  /** public thumbnail (null when the store has no photo) */
  photoUrl: string | null;
  lastScannedAt: string;
}

/**
 * Customer-facing store name: zh-CN → nameZh (fallback Korean name); en → nameEn → nameZh → name; ko → name.
 */
export function storeDisplayName(s: { name: string; nameZh?: string | null; nameEn?: string | null }, lang: string = "zh-CN"): string {
  return localizedName(s, lang);
}

export function publicStorePhotoUrl(s: { id: string; photoKey: string | null; updatedAt: Date }): string | null {
  return s.photoKey ? `/api/public/stores/${s.id}/photo?v=${s.updatedAt.getTime().toString(36)}` : null;
}

/**
 * Attribution candidates: distinct ACTIVE stores scanned by this browser (visitor) or this customer (any device),
 * most recently scanned first.
 */
export async function storeCandidates(db: DbLike, who: { visitorId?: string | null; userId?: string | null }, lang: string = "zh-CN"): Promise<StoreCandidate[]> {
  const or: { visitorId?: string; userId?: string }[] = [];
  if (isVisitorId(who.visitorId)) or.push({ visitorId: who.visitorId });
  if (who.userId) or.push({ userId: who.userId });
  if (!or.length) return [];
  const groups = await db.scan.groupBy({ by: ["storeId"], where: { OR: or, store: { status: "ACTIVE" } }, _max: { scannedAt: true } });
  if (!groups.length) return [];
  const stores = await db.store.findMany({ where: { id: { in: groups.map((g) => g.storeId) }, status: "ACTIVE" }, select: { id: true, code: true, name: true, nameZh: true, nameEn: true, photoKey: true, updatedAt: true } });
  const byId = new Map(stores.map((s) => [s.id, s]));
  return groups
    .filter((g) => byId.has(g.storeId))
    .sort((a, b) => (b._max.scannedAt?.getTime() ?? 0) - (a._max.scannedAt?.getTime() ?? 0) || a.storeId.localeCompare(b.storeId))
    .map((g) => {
      const s = byId.get(g.storeId)!;
      return { id: s.id, code: s.code, name: storeDisplayName(s, lang), photoUrl: publicStorePhotoUrl(s), lastScannedAt: g._max.scannedAt!.toISOString() };
    });
}
