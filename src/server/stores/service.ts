/**
 * QR 제휴 매장 (HANDOFF 2.3): ADMIN registers stores. The store code (S0001…) is issued at creation and never changes.
 * bankAccount / accountHolder / bizRegNo / ownerName / phone are personal-ish data: the list masks them, a full read
 * (detail / update response) writes pii_access_logs. STORE login accounts are created with POST /api/admin/users
 * {role: "STORE", storeId}.
 */
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { logPiiAccess, writeAudit } from "../audit";
import { ApiError, badRequest, forbidden, notFound } from "../errors";
import { getDb, Prisma, type Store, type Tx } from "../db";
import { UPLOAD } from "../config";
import { can } from "../rbac/permissions";
import type { Actor } from "../rbac/ownership";
import { getStorage } from "../storage";
import { makePhotoThumb } from "../media/thumb";
import { sniff } from "../media/sniff";
import { publicStorePhotoUrl } from "../tracking/scan";
import { nextStoreCode, storeQrTarget } from "./code";

export const STORE_STATUSES = ["ACTIVE", "SUSPENDED", "CLOSED"] as const;

const phone = z.string().trim().max(30).regex(/^[0-9+\-\s()]*$/, "전화번호 형식");
const fields = {
  name: z.string().trim().min(1).max(80),
  /** 중국어 매장명 (customers zh-CN, QR card) — "" = use the Korean name */
  nameZh: z.string().trim().max(80),
  /** legacy 영어 매장명: still accepted (old clients) and stored, never shown — English was removed */
  nameEn: z.string().trim().max(80),
  addr: z.string().trim().max(200),
  ownerName: z.string().trim().max(60),
  phone,
  bankName: z.string().trim().max(40),
  bankAccount: z.string().trim().max(40).regex(/^[0-9\-\s]*$/, "계좌번호는 숫자와 - 만 입력합니다."),
  accountHolder: z.string().trim().max(60),
  bizRegNo: z.string().trim().max(20).regex(/^[0-9\-]*$/, "사업자등록번호는 숫자와 - 만 입력합니다."),
  industry: z.string().trim().max(40),
  memo: z.string().trim().max(2000),
  status: z.enum(STORE_STATUSES),
};

export const storeCreateSchema = z
  .object({
    name: fields.name,
    nameZh: fields.nameZh.optional(),
    nameEn: fields.nameEn.optional(),
    addr: fields.addr.optional(),
    ownerName: fields.ownerName.optional(),
    phone: fields.phone.optional(),
    bankName: fields.bankName.optional(),
    bankAccount: fields.bankAccount.optional(),
    accountHolder: fields.accountHolder.optional(),
    bizRegNo: fields.bizRegNo.optional(),
    industry: fields.industry.optional(),
    memo: fields.memo.optional(),
    status: fields.status.optional(),
  })
  .strict();

/** `code` is not accepted (immutable) — strict() rejects it with 400 VALIDATION */
export const storePatchSchema = z
  .object({
    name: fields.name.optional(),
    nameZh: fields.nameZh.optional(),
    nameEn: fields.nameEn.optional(),
    addr: fields.addr.optional(),
    ownerName: fields.ownerName.optional(),
    phone: fields.phone.optional(),
    bankName: fields.bankName.optional(),
    bankAccount: fields.bankAccount.optional(),
    accountHolder: fields.accountHolder.optional(),
    bizRegNo: fields.bizRegNo.optional(),
    industry: fields.industry.optional(),
    memo: fields.memo.optional(),
    status: fields.status.optional(),
    /** reason for the audit log (optional) */
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

export const STORE_PII_FIELDS = ["ownerName", "phone", "bankName", "bankAccount", "accountHolder", "bizRegNo", "users.email"];

const mask = (v: string, keep = 4) => {
  const d = v.replace(/\D/g, "");
  return d ? "*".repeat(Math.max(d.length - keep, 0)) + d.slice(-keep) : "";
};

function photoUrls(s: Store) {
  return {
    /** ADMIN original (auth) */
    photoUrl: s.photoKey ? `/api/admin/stores/${s.id}/photo` : null,
    /** public thumbnail used in the customer store-choice list (ACTIVE stores only) */
    photoThumbUrl: publicStorePhotoUrl(s),
  };
}

function common(s: Store) {
  return {
    id: s.id,
    code: s.code,
    name: s.name,
    nameZh: s.nameZh,
    addr: s.addr,
    industry: s.industry,
    status: s.status,
    active: s.status === "ACTIVE",
    ...photoUrls(s),
    /** what the QR encodes */
    qrTarget: storeQrTarget(s.code),
    qrPngUrl: `/api/admin/stores/${s.id}/qr.png`,
    qrPdfUrl: `/api/admin/stores/${s.id}/qr.pdf`,
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
  };
}

/** list row: PII masked (no access log) */
export function storeListView(s: Store) {
  return {
    ...common(s),
    ownerName: s.ownerName ? s.ownerName.slice(0, 1) + "*".repeat(Math.max(s.ownerName.length - 1, 1)) : "",
    phoneMasked: mask(s.phone),
    bankName: s.bankName,
    bankAccountMasked: mask(s.bankAccount),
    bizRegNoMasked: mask(s.bizRegNo, 5),
  };
}

type StoreUser = { id: string; email: string | null; name: string | null; status: string; lastLoginAt: Date | null };

/** full view (ADMIN detail) — caller logs PII access */
export function storeAdminView(s: Store, users: StoreUser[]) {
  return {
    ...common(s),
    ownerName: s.ownerName,
    phone: s.phone,
    bankName: s.bankName,
    bankAccount: s.bankAccount,
    accountHolder: s.accountHolder,
    bizRegNo: s.bizRegNo,
    memo: s.memo,
    createdBy: s.createdBy,
    /** STORE login accounts linked to this store (create with POST /api/admin/users {role:"STORE", storeId}) */
    users: users.map((u) => ({ id: u.id, email: u.email, name: u.name, status: u.status, lastLoginAt: u.lastLoginAt?.toISOString() ?? null })),
  };
}

function assertManager(actor: Actor) {
  if (!can(actor.role, "store:manage")) throw forbidden();
}

export async function listStores(actor: Actor, q: { q?: string; status?: (typeof STORE_STATUSES)[number]; take?: number; cursor?: string }) {
  assertManager(actor);
  const take = Math.min(Math.max(q.take ?? 50, 1), 200);
  const term = q.q?.trim();
  const where: Prisma.StoreWhereInput = {
    ...(q.status ? { status: q.status } : {}),
    ...(term ? { OR: [{ code: { contains: term, mode: "insensitive" } }, { name: { contains: term, mode: "insensitive" } }, { nameZh: { contains: term, mode: "insensitive" } }, { addr: { contains: term, mode: "insensitive" } }] } : {}),
  };
  const rows = await getDb().store.findMany({ where, orderBy: [{ code: "asc" }, { id: "asc" }], take: take + 1, ...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}) });
  const page = rows.slice(0, take);
  return { items: page.map(storeListView), nextCursor: rows.length > take ? page[page.length - 1]!.id : null };
}

async function loadFull(id: string) {
  const db = getDb();
  const s = await db.store.findUnique({ where: { id } });
  if (!s) throw notFound();
  const users = await db.user.findMany({ where: { storeId: id, role: "STORE" }, select: { id: true, email: true, name: true, status: true, lastLoginAt: true }, orderBy: { createdAt: "asc" } });
  return { s, users };
}

export async function getStore(actor: Actor, id: string, ip: string, purpose = "admin.stores.detail") {
  assertManager(actor);
  const { s, users } = await loadFull(id);
  await logPiiAccess(getDb(), { actor, targetType: "store", targetId: id, fields: STORE_PII_FIELDS, purpose, ip });
  return storeAdminView(s, users);
}

export async function createStore(actor: Actor, body: unknown, ip: string) {
  assertManager(actor);
  const b = storeCreateSchema.parse(body);
  const db = getDb();
  const id = await db.$transaction(async (tx) => {
    const code = await nextStoreCode(tx);
    const s = await tx.store.create({ data: { ...b, code, createdBy: actor.id } });
    await writeAudit(tx, { actor, action: "store.create", targetType: "store", targetId: s.id, after: s, ip });
    return s.id;
  });
  return getStore(actor, id, ip, "admin.stores.create");
}

export async function updateStore(actor: Actor, id: string, body: unknown, ip: string) {
  assertManager(actor);
  const { reason, ...b } = storePatchSchema.parse(body);
  const db = getDb();
  const before = await db.store.findUnique({ where: { id } });
  if (!before) throw notFound();
  if (Object.keys(b).length) await db.$transaction((tx) => applyStorePatch(tx, actor, before, b, reason, ip));
  return getStore(actor, id, ip, "admin.stores.update");
}

/**
 * The store update itself (validated patch, audited store.update). Shared by the ADMIN edit above and the approval of
 * a store's own change request (src/server/partner-changes.ts) — one place, one rule.
 */
export async function applyStorePatch(tx: Tx, actor: Actor, before: Store, b: Omit<z.infer<typeof storePatchSchema>, "reason">, reason: string | undefined, ip: string | undefined) {
  const after = await tx.store.update({ where: { id: before.id }, data: b });
  const changed = Object.fromEntries(Object.keys(b).map((k) => [k, (after as Record<string, unknown>)[k]]));
  const prev = Object.fromEntries(Object.keys(b).map((k) => [k, (before as Record<string, unknown>)[k]]));
  await writeAudit(tx, { actor, action: "store.update", targetType: "store", targetId: before.id, before: prev, after: { ...changed, reason }, ip });
  return after;
}

/** PUT /api/admin/stores/:id/photo (multipart `file`, JPG/PNG/WebP). Replaces the previous photo. */
export async function uploadStorePhoto(actor: Actor, id: string, form: FormData, ip: string) {
  assertManager(actor);
  const db = getDb();
  const s = await db.store.findUnique({ where: { id } });
  if (!s) throw notFound();
  const file = form.get("file");
  if (!(file instanceof File)) throw badRequest("FILE_REQUIRED", "사진 파일을 선택하세요.");
  if (file.size > UPLOAD.PHOTO_MAX_BYTES) throw new ApiError(413, "FILE_TOO_LARGE", `사진은 ${Math.floor(UPLOAD.PHOTO_MAX_BYTES / 1024 / 1024)}MB 이하만 올릴 수 있습니다.`);
  const buf = new Uint8Array(await file.arrayBuffer());
  const sn = sniff(buf);
  if (!sn || sn.kind !== "photo") throw new ApiError(415, "UNSUPPORTED_TYPE", "사진(JPG·PNG·WebP)만 올릴 수 있습니다.");
  const storage = getStorage();
  const tag = randomBytes(6).toString("hex");
  const key = `stores/${id}/photo-${tag}.${sn.ext}`;
  await storage.put(key, buf, sn.mime);
  const thumb = await makePhotoThumb(buf, sn.ext);
  const thumbKey = thumb ? `stores/${id}/thumb-${tag}.jpg` : null;
  if (thumb && thumbKey) await storage.put(thumbKey, thumb, "image/jpeg");
  try {
    await db.$transaction(async (tx) => {
      await tx.store.update({ where: { id }, data: { photoKey: key, photoThumbKey: thumbKey } });
      await writeAudit(tx, { actor, action: "store.photo", targetType: "store", targetId: id, before: { photoKey: s.photoKey }, after: { photoKey: key, photoThumbKey: thumbKey, bytes: buf.byteLength }, ip });
    });
  } catch (e) {
    await storage.delete(key).catch(() => {});
    if (thumbKey) await storage.delete(thumbKey).catch(() => {});
    throw e;
  }
  for (const k of [s.photoKey, s.photoThumbKey]) if (k) await storage.delete(k).catch(() => {});
  return getStore(actor, id, ip, "admin.stores.photo");
}

export async function deleteStorePhoto(actor: Actor, id: string, ip: string) {
  assertManager(actor);
  const db = getDb();
  const s = await db.store.findUnique({ where: { id } });
  if (!s) throw notFound();
  if (s.photoKey) {
    await db.$transaction(async (tx) => {
      await tx.store.update({ where: { id }, data: { photoKey: null, photoThumbKey: null } });
      await writeAudit(tx, { actor, action: "store.photo.delete", targetType: "store", targetId: id, before: { photoKey: s.photoKey }, ip });
    });
    for (const k of [s.photoKey, s.photoThumbKey]) if (k) await getStorage().delete(k).catch(() => {});
  }
  return getStore(actor, id, ip, "admin.stores.photo");
}

const mimeOfKey = (k: string) => (k.endsWith(".png") ? "image/png" : k.endsWith(".webp") ? "image/webp" : "image/jpeg");

/** storage key + mime of a store photo. Public: ACTIVE stores only, thumbnail preferred. */
export async function storePhotoObject(id: string, opts: { publicOnly: boolean; thumb: boolean }) {
  const s = await getDb().store.findUnique({ where: { id }, select: { status: true, photoKey: true, photoThumbKey: true } });
  if (!s || !s.photoKey || (opts.publicOnly && s.status !== "ACTIVE")) throw notFound();
  const key = opts.thumb && s.photoThumbKey ? s.photoThumbKey : s.photoKey;
  return { key, mime: mimeOfKey(key) };
}

/** STORE: own store profile (bank account masked; no shop/travel data anywhere in store responses) */
export async function getOwnStore(actor: Actor) {
  if (actor.role !== "STORE" || !actor.storeId) throw forbidden();
  const s = await getDb().store.findUnique({ where: { id: actor.storeId } });
  if (!s) throw notFound();
  return {
    id: s.id, code: s.code, name: s.name, addr: s.addr, ownerName: s.ownerName, phone: s.phone, industry: s.industry, status: s.status,
    bankName: s.bankName, bankAccountMasked: mask(s.bankAccount), accountHolder: s.accountHolder, photoThumbUrl: publicStorePhotoUrl(s),
  };
}
