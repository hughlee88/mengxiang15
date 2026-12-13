/**
 * 여행사 (agencies) master data — ADMIN only. AGENCY login accounts are created with POST /api/admin/users
 * {role: "AGENCY", agencyId}. Bank / business numbers and contact data are logged on full reads (pii_access_logs).
 * The optional external link (linkUrl) is public business info shown to customers with the agency name; ADMIN edits are
 * audited (agency.update) like every other agency field (agencies have no approval step).
 */
import { z } from "zod";
import { logPiiAccess, writeAudit } from "./audit";
import { forbidden, notFound } from "./errors";
import { getDb, type Agency, type Tx } from "./db";
import { can } from "./rbac/permissions";
import { zExternalLink } from "./listings/validate";
import type { Actor } from "./rbac/ownership";
import { applyPartnerActiveChange, partnerChangeSummary } from "./partner-status";

const fields = {
  name: z.string().trim().min(1).max(80),
  /** 중국어 여행사명 (customers zh-CN) — "" = Korean name */
  nameZh: z.string().trim().max(80),
  /** legacy 영어 여행사명: still accepted (old clients) and stored, never shown — English was removed */
  nameEn: z.string().trim().max(80),
  contactName: z.string().trim().max(60),
  phone: z.string().trim().max(30).regex(/^[0-9+\-\s()]*$/, "전화번호 형식"),
  wechatId: z.string().trim().max(40).regex(/^[A-Za-z0-9_\-.+@]*$/, "위챗 ID 형식"),
  bankName: z.string().trim().max(40),
  bankAccount: z.string().trim().max(40).regex(/^[0-9\-\s]*$/, "계좌번호는 숫자와 - 만 입력합니다."),
  accountHolder: z.string().trim().max(60),
  bizRegNo: z.string().trim().max(20).regex(/^[0-9\-]*$/, "사업자등록번호는 숫자와 - 만 입력합니다."),
  /** optional homepage / landing page (customers: tour / travel product pages); "" / null = none */
  linkUrl: zExternalLink,
  active: z.boolean(),
};
export const agencyCreateSchema = z.object({ ...fields, ...Object.fromEntries(Object.entries(fields).filter(([k]) => k !== "name").map(([k, v]) => [k, v.optional()])) }).strict();
export const agencyPatchSchema = z.object(Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.optional()]))).strict();

export const AGENCY_PII_FIELDS = ["contactName", "phone", "wechatId", "bankName", "bankAccount", "accountHolder", "bizRegNo"];

const mask = (v: string, keep = 4) => {
  const d = v.replace(/\D/g, "");
  return d ? "*".repeat(Math.max(d.length - keep, 0)) + d.slice(-keep) : "";
};

function listView(a: Agency) {
  return { id: a.id, name: a.name, nameZh: a.nameZh, active: a.active, contactName: a.contactName ? a.contactName.slice(0, 1) + "*" : "", phoneMasked: mask(a.phone), createdAt: a.createdAt.toISOString(), updatedAt: a.updatedAt.toISOString() };
}

function fullView(a: Agency, users: { id: string; email: string | null; name: string | null; status: string; partnerSuspendedAt: Date | null }[]) {
  return {
    ...listView(a), linkUrl: a.linkUrl ?? null, contactName: a.contactName, phone: a.phone, wechatId: a.wechatId, bankName: a.bankName, bankAccount: a.bankAccount, accountHolder: a.accountHolder, bizRegNo: a.bizRegNo,
    /** partnerSuspended: suspended by this agency's 거래 중단 (restored on re-activation) */
    users: users.map(({ partnerSuspendedAt, ...u }) => ({ ...u, partnerSuspended: partnerSuspendedAt !== null })),
  };
}

function assertManager(actor: Actor) {
  if (!can(actor.role, "agency:manage")) throw forbidden();
}

export async function listAgencies(actor: Actor) {
  assertManager(actor);
  return { items: (await getDb().agency.findMany({ orderBy: [{ name: "asc" }, { id: "asc" }], take: 500 })).map(listView) };
}

export async function getAgency(actor: Actor, id: string, ip: string, purpose = "admin.agencies.detail") {
  assertManager(actor);
  const db = getDb();
  const a = await db.agency.findUnique({ where: { id } });
  if (!a) throw notFound();
  const users = await db.user.findMany({ where: { agencyId: id, role: "AGENCY" }, select: { id: true, email: true, name: true, status: true, partnerSuspendedAt: true }, orderBy: { createdAt: "asc" } });
  await logPiiAccess(db, { actor, targetType: "agency", targetId: id, fields: AGENCY_PII_FIELDS, purpose, ip });
  return fullView(a, users);
}

export async function createAgency(actor: Actor, body: unknown, ip: string) {
  assertManager(actor);
  const b = agencyCreateSchema.parse(body);
  const id = await getDb().$transaction(async (tx) => {
    const a = await tx.agency.create({ data: b as typeof b & { name: string } });
    await writeAudit(tx, { actor, action: "agency.create", targetType: "agency", targetId: a.id, after: a, ip });
    return a.id;
  });
  return getAgency(actor, id, ip, "admin.agencies.create");
}

export async function updateAgency(actor: Actor, id: string, body: unknown, ip: string) {
  assertManager(actor);
  const b = agencyPatchSchema.parse(body);
  const db = getDb();
  const before = await db.agency.findUnique({ where: { id } });
  if (!before) throw notFound();
  const partner = Object.keys(b).length ? await db.$transaction((tx) => applyAgencyPatch(tx, actor, before, b, ip)) : null;
  const out = await getAgency(actor, id, ip, "admin.agencies.update");
  return partner ? { ...out, accountChange: partnerChangeSummary(partner) } : out;
}

/**
 * The agency update itself (validated patch, audited agency.update, 거래 중단 / 재개 of its accounts). Shared by the ADMIN
 * edit above and the approval of the agency's own change request (src/server/partner-changes.ts).
 */
export async function applyAgencyPatch(tx: Tx, actor: Actor, before: Agency, b: z.infer<typeof agencyPatchSchema>, ip: string | undefined) {
  const after = await tx.agency.update({ where: { id: before.id }, data: b });
  await writeAudit(tx, { actor, action: "agency.update", targetType: "agency", targetId: before.id, before, after, ip });
  // 거래 중단 / 재개: AGENCY accounts suspended / restored in the same transaction (src/server/partner-status.ts)
  return applyPartnerActiveChange(tx, actor, "agency", before.id, before.active, after.active, ip);
}
