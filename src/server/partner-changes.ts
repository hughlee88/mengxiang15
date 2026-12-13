/**
 * 거래처 변경 요청 (owner decision 2026-12-13): partners edit their own business info and payout account, and the change
 * waits for operator approval ("변경 대기").
 *
 * Who / what (the fields ADMIN edits today for each, minus platform-controlled ones — codes, status / active, fee or tax
 * settings, memo, Chinese names, links, attribution):
 *  - STORE (QR 매장 사장님, own store = actor.storeId): 매장명, 주소, 대표자, 연락처, 사업자등록번호, 은행, 계좌번호, 예금주
 *    (stores; ADMIN edit = stores/service.ts updateStore).
 *  - BROKER (own office = actor.officeId): the 5 legal office fields + 사업자등록번호 (broker_offices; ADMIN edit =
 *    offices.ts updateOffice). Brokers have no payout account in the app. The former direct broker edit of the legal
 *    fields is replaced by this request (offices.ts answers CHANGE_REQUEST_REQUIRED).
 *  - AGENCY (own agency = actor.agencyId): 여행사명, 담당자, 연락처, 사업자등록번호, 은행, 계좌번호, 예금주 (agencies; ADMIN
 *    edit = agencies.ts updateAgency).
 *  - SELLER (own user): 판매자 이름, 연락처 (users; ADMIN edit = users.ts patchUser) + 사업자등록번호, 은행, 계좌번호, 예금주
 *    (seller_payout_accounts; ADMIN edit = commerce/suppliers.ts putSellerAccount).
 *  ADVERTISER accounts are not covered (their partner pages have no business / payout fields in the app).
 *
 * Flow: the partner sees the live values (account number masked, last 4) and submits the changed fields → one PENDING
 * partner_change_requests row per target (a new submission replaces the proposal of the pending one; partial unique
 * index). Live data is untouched until ADMIN approves: approval re-validates the proposal with the ADMIN edit's schema
 * and applies it through the same apply function as the ADMIN edit (same audit rows), in one transaction with the
 * status change. Reject needs a reason, which the partner sees. The partner can cancel a pending request.
 *
 * Privacy: partner responses never contain the full account number (masked, also in the proposal). ADMIN's queue shows
 * account numbers masked (before → after); the full numbers are revealed one request at a time, PII-logged. Queue reads
 * of contact fields, approval (reads / writes the full account) and the partner's own account submission are
 * PII-logged. Audit rows of the request itself (partner_change.request / cancel / approve / reject) carry the masked
 * proposal. ADMIN is not notified by message (every notification template is a registered Kakao alimtalk template; no
 * new one is added for this) — the PENDING count is on '오늘 할 일' and the menu badge (ops/todo.ts).
 */
import { z } from "zod";
import { logPiiAccess, writeAudit } from "./audit";
import { ApiError, forbidden, notFound } from "./errors";
import { Prisma, type Db, type Tx } from "./db";
import type { PartnerChangeStatus, PartnerChangeTarget } from "./db/generated/enums";
import type { Actor } from "./rbac/ownership";
import { can } from "./rbac/permissions";
import { maskAccountNo } from "./settlement/payee-bank";
import { applyStorePatch, storePatchSchema } from "./stores/service";
import { adminOfficeSchema, applyOfficePatch } from "./offices";
import { agencyPatchSchema, applyAgencyPatch } from "./agencies";
import { applySellerAccount, sellerAccountSchema } from "./commerce/suppliers";
import { patchSchema as userPatchSchema } from "./users";
import { scheduleTranslationRun } from "./translate/jobs";

type DbLike = Db | Tx;
export type ChangeKind = PartnerChangeTarget;

interface FieldDef {
  key: string;
  label: string;
  /** account number: masked everywhere except the ADMIN reveal */
  account?: boolean;
}

const BANK: FieldDef[] = [
  { key: "bankName", label: "은행" },
  { key: "bankAccount", label: "계좌번호", account: true },
  { key: "accountHolder", label: "예금주" },
];

/** fields a partner may propose, in display order */
export const CHANGE_FIELDS: Record<ChangeKind, readonly FieldDef[]> = {
  STORE: [
    { key: "name", label: "매장명" }, { key: "addr", label: "주소" }, { key: "ownerName", label: "대표자" }, { key: "phone", label: "연락처" },
    { key: "bizRegNo", label: "사업자등록번호" }, ...BANK,
  ],
  OFFICE: [
    { key: "name", label: "사무소명" }, { key: "addr", label: "소재지" }, { key: "tel", label: "전화번호" }, { key: "regNo", label: "중개사무소 등록번호" },
    { key: "brokerName", label: "대표 공인중개사" }, { key: "bizRegNo", label: "사업자등록번호" },
  ],
  AGENCY: [
    { key: "name", label: "여행사명" }, { key: "contactName", label: "담당자" }, { key: "phone", label: "연락처" }, { key: "bizRegNo", label: "사업자등록번호" }, ...BANK,
  ],
  SELLER: [{ key: "name", label: "판매자 이름" }, { key: "phone", label: "연락처" }, { key: "bizRegNo", label: "사업자등록번호" }, ...BANK],
};

export const KIND_LABEL: Record<ChangeKind, string> = { STORE: "QR 매장", OFFICE: "중개사무소", AGENCY: "여행사", SELLER: "직접 판매자" };

const SELLER_ACCOUNT_KEYS = ["bankName", "bankAccount", "accountHolder", "bizRegNo"] as const;
const ACCOUNT_PII = ["bankName", "bankAccount", "accountHolder"];

/**
 * Request schemas: the ADMIN edit's own field validators (strict — any other key, e.g. status / code / active / fee
 * fields, is a 400 VALIDATION).
 */
const s = storePatchSchema.shape;
const o = adminOfficeSchema.shape;
const a = agencyPatchSchema.shape;
const sa = sellerAccountSchema.shape;
const REQUEST_SCHEMAS: Record<ChangeKind, z.ZodType<Record<string, unknown>>> = {
  STORE: z.object({ name: s.name, addr: s.addr, ownerName: s.ownerName, phone: s.phone, bizRegNo: s.bizRegNo, bankName: s.bankName, bankAccount: s.bankAccount, accountHolder: s.accountHolder }).strict(),
  OFFICE: z.object({ name: o.name, addr: o.addr, tel: o.tel, regNo: o.regNo, brokerName: o.brokerName, bizRegNo: o.bizRegNo }).partial().strict(),
  AGENCY: z.object({ name: a.name!, contactName: a.contactName!, phone: a.phone!, bizRegNo: a.bizRegNo!, bankName: a.bankName!, bankAccount: a.bankAccount!, accountHolder: a.accountHolder! }).strict(),
  SELLER: z
    .object({ name: userPatchSchema.shape.name, phone: userPatchSchema.shape.phone, bizRegNo: sa.bizRegNo.optional(), bankName: sa.bankName.optional(), bankAccount: sa.bankAccount.optional(), accountHolder: sa.accountHolder.optional() })
    .strict(),
};

const submitSchema = z.object({ changes: z.record(z.string(), z.unknown()) }).strict();
const rejectSchema = z.object({ reason: z.string().trim().min(1, "반려 사유를 입력하세요.").max(500) }).strict();

/** values compared / stored as strings ("" = empty; office bizRegNo null and seller phone null read as "") */
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

/** the partner target of the caller (from the session, never from the request) */
export function ownTarget(actor: Actor): { kind: ChangeKind; id: string } {
  if (!can(actor.role, "partner_info:request_own")) throw forbidden();
  if (actor.role === "STORE" && actor.storeId) return { kind: "STORE", id: actor.storeId };
  if (actor.role === "BROKER" && actor.officeId) return { kind: "OFFICE", id: actor.officeId };
  if (actor.role === "AGENCY" && actor.agencyId) return { kind: "AGENCY", id: actor.agencyId };
  if (actor.role === "SELLER") return { kind: "SELLER", id: actor.id };
  throw forbidden("연결된 거래처가 없습니다.");
}

/** live values of the changeable fields + a display title; null when the target does not exist */
async function liveValues(db: DbLike, kind: ChangeKind, id: string): Promise<{ title: string; values: Record<string, string> } | null> {
  const pick = (row: Record<string, unknown>) => Object.fromEntries(CHANGE_FIELDS[kind].map((f) => [f.key, str(row[f.key])]));
  if (kind === "STORE") {
    const r = await db.store.findUnique({ where: { id } });
    return r ? { title: `${r.code} ${r.name}`, values: pick(r) } : null;
  }
  if (kind === "OFFICE") {
    const r = await db.brokerOffice.findUnique({ where: { id } });
    return r ? { title: r.name || "(이름 없음)", values: pick(r) } : null;
  }
  if (kind === "AGENCY") {
    const r = await db.agency.findUnique({ where: { id } });
    return r ? { title: r.name, values: pick(r) } : null;
  }
  const u = await db.user.findUnique({ where: { id }, select: { role: true, name: true, phone: true, sellerPayoutAccount: true } });
  if (!u || u.role !== "SELLER") return null;
  const acc = u.sellerPayoutAccount;
  return { title: u.name ?? "", values: pick({ name: u.name, phone: u.phone, bizRegNo: acc?.bizRegNo, bankName: acc?.bankName, bankAccount: acc?.bankAccount, accountHolder: acc?.accountHolder }) };
}

const fieldOf = (kind: ChangeKind, key: string) => CHANGE_FIELDS[kind].find((f) => f.key === key);
const isAccount = (kind: ChangeKind, key: string) => !!fieldOf(kind, key)?.account;
const show = (kind: ChangeKind, key: string, v: string) => (isAccount(kind, key) ? maskAccountNo(v) : v);

/** proposal with the account number masked (audit rows, partner responses) */
function maskedProposal(kind: ChangeKind, p: Record<string, string>) {
  return Object.fromEntries(Object.entries(p).map(([k, v]) => [k, show(kind, k, v)]));
}

const proposalOf = (kind: ChangeKind, json: Prisma.JsonValue): Record<string, string> => {
  const o = (json && typeof json === "object" && !Array.isArray(json) ? json : {}) as Record<string, unknown>;
  return Object.fromEntries(CHANGE_FIELDS[kind].filter((f) => f.key in o).map((f) => [f.key, str(o[f.key])]));
};

/** before → after rows of a proposal (account numbers masked) */
function changeRows(kind: ChangeKind, proposal: Record<string, string>, live: Record<string, string> | null) {
  return CHANGE_FIELDS[kind]
    .filter((f) => f.key in proposal)
    .map((f) => ({ key: f.key, label: f.label, account: !!f.account, before: live ? show(kind, f.key, live[f.key] ?? "") : null, after: show(kind, f.key, proposal[f.key]!) }));
}

/** PII log targets of a set of fields (seller: name / phone live on the user, the rest on seller_account) */
function piiTargets(kind: ChangeKind, id: string, keys: string[]) {
  if (kind !== "SELLER") return [{ targetType: { STORE: "store", OFFICE: "office", AGENCY: "agency" }[kind], targetId: id, fields: keys }];
  const user: string[] = keys.filter((k) => k === "name" || k === "phone");
  const acc = keys.filter((k) => !user.includes(k));
  return [...(user.length ? [{ targetType: "user", targetId: id, fields: user }] : []), ...(acc.length ? [{ targetType: "seller_account", targetId: id, fields: acc }] : [])];
}

async function logPii(db: DbLike, actor: Actor, kind: ChangeKind, id: string, keys: string[], purpose: string, ip?: string) {
  for (const t of piiTargets(kind, id, keys)) if (t.fields.length) await logPiiAccess(db, { actor, targetType: t.targetType, targetId: t.targetId, fields: t.fields, purpose, ip });
}

function requestView(kind: ChangeKind, r: { id: string; status: PartnerChangeStatus; proposed: Prisma.JsonValue; createdAt: Date; updatedAt: Date; decidedAt: Date | null; reason: string | null }, live: Record<string, string> | null) {
  return {
    id: r.id,
    status: r.status,
    changes: changeRows(kind, proposalOf(kind, r.proposed), live),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    decidedAt: r.decidedAt?.toISOString() ?? null,
    reason: r.reason,
  };
}

// ───────────────────────────── partner (내 정보) ─────────────────────────────

/** GET /api/partner-info — own live values (account masked) + the pending request + the last decided one */
export async function getOwnPartnerInfo(db: Db, actor: Actor) {
  const t = ownTarget(actor);
  const live = await liveValues(db, t.kind, t.id);
  if (!live) throw notFound();
  const [pending, last] = await Promise.all([
    db.partnerChangeRequest.findFirst({ where: { targetType: t.kind, targetId: t.id, status: "PENDING" } }),
    db.partnerChangeRequest.findFirst({ where: { targetType: t.kind, targetId: t.id, status: { not: "PENDING" } }, orderBy: [{ updatedAt: "desc" }, { id: "desc" }] }),
  ]);
  return {
    kind: t.kind,
    kindLabel: KIND_LABEL[t.kind],
    title: live.title,
    fields: CHANGE_FIELDS[t.kind].map((f) => ({ key: f.key, label: f.label, account: !!f.account, value: show(t.kind, f.key, live.values[f.key] ?? "") })),
    pending: pending ? requestView(t.kind, pending, live.values) : null,
    last: last ? requestView(t.kind, last, null) : null,
  };
}

/**
 * PUT /api/partner-info {changes: {field: value}} — the caller's own target only. Only changed fields are kept; values
 * are validated with the ADMIN edit's rules (unknown / platform-controlled keys → 400). Replaces the proposal of a
 * pending request. Live data is not changed.
 */
export async function submitOwnChange(db: Db, actor: Actor, body: unknown, ip?: string) {
  const t = ownTarget(actor);
  const { changes } = submitSchema.parse(body);
  const parsed = REQUEST_SCHEMAS[t.kind].parse(changes);
  const live = await liveValues(db, t.kind, t.id);
  if (!live) throw notFound();
  const proposal: Record<string, string> = {};
  for (const f of CHANGE_FIELDS[t.kind]) {
    if (!(f.key in parsed) || parsed[f.key] === undefined) continue;
    const v = str(parsed[f.key]);
    if (v !== (live.values[f.key] ?? "")) proposal[f.key] = v;
  }
  if (!Object.keys(proposal).length) throw new ApiError(400, "NO_CHANGES", "바뀐 항목이 없습니다.");
  // the whole result must still pass the ADMIN rules (e.g. seller: 계좌번호 needs 은행 + 예금주)
  validateResult(t.kind, { ...live.values, ...proposal }, proposal);
  const masked = maskedProposal(t.kind, proposal);
  const write = async (tx: Tx) => {
    const cur = await tx.partnerChangeRequest.findFirst({ where: { targetType: t.kind, targetId: t.id, status: "PENDING" } });
    const r = cur
      ? await tx.partnerChangeRequest.update({ where: { id: cur.id }, data: { proposed: proposal, requestedBy: actor.id } })
      : await tx.partnerChangeRequest.create({ data: { targetType: t.kind, targetId: t.id, proposed: proposal, requestedBy: actor.id } });
    await writeAudit(tx, {
      actor, action: "partner_change.request", targetType: "partner_change_request", targetId: r.id,
      before: cur ? { proposed: maskedProposal(t.kind, proposalOf(t.kind, cur.proposed)) } : null,
      after: { target: `${t.kind}:${t.id}`, proposed: masked, replaced: !!cur }, ip,
    });
    // the partner's own account data written into the request
    const accountKeys = Object.keys(proposal).filter((k) => ACCOUNT_PII.includes(k));
    if (accountKeys.length) await logPii(tx, actor, t.kind, t.id, accountKeys, "partner.change_request.submit", ip);
  };
  try {
    await db.$transaction(write);
  } catch (e) {
    // two submissions at once: the other one created the pending row first → update it
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") await db.$transaction(write);
    else throw e;
  }
  return getOwnPartnerInfo(db, actor);
}

/** DELETE /api/partner-info — cancel the own pending request (409 NO_PENDING when there is none) */
export async function cancelOwnChange(db: Db, actor: Actor, ip?: string) {
  const t = ownTarget(actor);
  await db.$transaction(async (tx) => {
    const cur = await tx.partnerChangeRequest.findFirst({ where: { targetType: t.kind, targetId: t.id, status: "PENDING" } });
    if (!cur) throw new ApiError(409, "NO_PENDING", "대기 중인 변경 요청이 없습니다.");
    const u = await tx.partnerChangeRequest.updateMany({ where: { id: cur.id, status: "PENDING" }, data: { status: "CANCELLED", decidedBy: actor.id, decidedAt: new Date() } });
    if (u.count !== 1) throw new ApiError(409, "STATUS_CHANGED", "요청 상태가 바뀌었습니다. 새로고침 후 다시 확인하세요.");
    await writeAudit(tx, { actor, action: "partner_change.cancel", targetType: "partner_change_request", targetId: cur.id, before: { status: "PENDING" }, after: { status: "CANCELLED" }, ip });
  });
  return getOwnPartnerInfo(db, actor);
}

/** cross-field ADMIN rules on the would-be result (per-field rules ran on the request schema) */
function validateResult(kind: ChangeKind, merged: Record<string, string>, proposal: Record<string, string>) {
  if (kind === "SELLER" && SELLER_ACCOUNT_KEYS.some((k) => k in proposal)) sellerAccountSchema.parse(Object.fromEntries(SELLER_ACCOUNT_KEYS.map((k) => [k, merged[k] ?? ""])));
}

// ───────────────────────────── ADMIN (거래처 변경 요청) ─────────────────────────────

function assertReviewer(actor: Actor) {
  if (!can(actor.role, "partner_change:review")) throw forbidden();
}

/**
 * GET /api/admin/partner-changes?status=PENDING|DONE — PENDING: oldest first, before (live) → after, account numbers
 * masked; the contact / business fields shown are PII-logged per target. DONE: last 100 decided / cancelled requests,
 * proposal only (masked; no live values read).
 */
export async function listChangeRequests(db: Db, actor: Actor, q: { status?: string }, ip?: string) {
  assertReviewer(actor);
  const done = q.status === "DONE";
  const rows = await db.partnerChangeRequest.findMany({
    where: done ? { status: { not: "PENDING" } } : { status: "PENDING" },
    orderBy: done ? [{ updatedAt: "desc" }, { id: "desc" }] : [{ createdAt: "asc" }, { id: "asc" }],
    take: done ? 100 : 200,
  });
  const userIds = [...new Set(rows.flatMap((r) => [r.requestedBy, r.decidedBy].filter((x): x is string => !!x)))];
  const users = new Map((userIds.length ? await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, role: true } }) : []).map((u) => [u.id, u]));
  const items = [];
  for (const r of rows) {
    const live = await liveValues(db, r.targetType, r.targetId);
    const proposal = proposalOf(r.targetType, r.proposed);
    if (!done && live) {
      const shown = Object.keys(proposal).filter((k) => !isAccount(r.targetType, k));
      if (shown.length) await logPii(db, actor, r.targetType, r.targetId, shown, "admin.partner_changes.list", ip);
    }
    const by = users.get(r.requestedBy);
    const dec = r.decidedBy ? users.get(r.decidedBy) : undefined;
    items.push({
      ...requestView(r.targetType, r, done ? null : (live?.values ?? null)),
      targetType: r.targetType,
      targetTypeLabel: KIND_LABEL[r.targetType],
      targetId: r.targetId,
      targetTitle: live?.title ?? "(삭제된 대상)",
      requestedBy: { id: r.requestedBy, name: by?.name ?? "", role: by?.role ?? null },
      decidedBy: r.decidedBy ? { id: r.decidedBy, name: dec?.name ?? "", role: dec?.role ?? null } : null,
      hasAccountChange: Object.keys(proposal).some((k) => isAccount(r.targetType, k)),
    });
  }
  return { status: done ? "DONE" : "PENDING", items };
}

/** POST /api/admin/partner-changes/:id/reveal — the full account number before (live) / after (proposed); PII-logged */
export async function revealChangeAccount(db: Db, actor: Actor, id: string, ip?: string) {
  assertReviewer(actor);
  const r = await db.partnerChangeRequest.findUnique({ where: { id } });
  if (!r) throw notFound();
  const accKey = CHANGE_FIELDS[r.targetType].find((f) => f.account)?.key;
  if (!accKey) throw new ApiError(400, "NO_ACCOUNT", "계좌가 없는 거래처입니다.");
  const proposal = proposalOf(r.targetType, r.proposed);
  const live = r.status === "PENDING" ? await liveValues(db, r.targetType, r.targetId) : null;
  await logPii(db, actor, r.targetType, r.targetId, ACCOUNT_PII, "admin.partner_changes.reveal", ip);
  return { id: r.id, before: live ? (live.values[accKey] ?? "") : null, after: accKey in proposal ? proposal[accKey]! : null };
}

/**
 * POST /api/admin/partner-changes/:id/approve — applies the proposal through the ADMIN edit's validation and apply
 * function, in one transaction with the status change (409 when no longer PENDING; 400 VALIDATION when the proposal no
 * longer passes, nothing applied).
 */
export async function approveChange(db: Db, actor: Actor, id: string, ip?: string) {
  assertReviewer(actor);
  const ipStr = ip ?? "";
  const res = await db.$transaction(async (tx) => {
    const r = await tx.partnerChangeRequest.findUnique({ where: { id } });
    if (!r) throw notFound();
    const u = await tx.partnerChangeRequest.updateMany({ where: { id, status: "PENDING" }, data: { status: "APPROVED", decidedBy: actor.id, decidedAt: new Date() } });
    if (u.count !== 1) throw new ApiError(409, "STATUS_CHANGED", "이미 처리되었거나 취소된 요청입니다. 새로고침 후 다시 확인하세요.");
    const kind = r.targetType;
    const proposal = proposalOf(kind, r.proposed);
    const reason = `거래처 변경 요청 승인 (${r.id})`;
    let queued = 0;
    if (kind === "STORE") {
      const before = await tx.store.findUnique({ where: { id: r.targetId } });
      if (!before) throw notFound();
      const { reason: _r, ...b } = storePatchSchema.parse(proposal);
      void _r;
      await applyStorePatch(tx, actor, before, b, reason, ipStr);
    } else if (kind === "OFFICE") {
      const before = await tx.brokerOffice.findUnique({ where: { id: r.targetId } });
      if (!before) throw notFound();
      queued = (await applyOfficePatch(tx, actor, before, adminOfficeSchema.partial().parse(proposal), ipStr)).queued;
    } else if (kind === "AGENCY") {
      const before = await tx.agency.findUnique({ where: { id: r.targetId } });
      if (!before) throw notFound();
      await applyAgencyPatch(tx, actor, before, agencyPatchSchema.parse(proposal), ipStr);
    } else {
      const user = await tx.user.findUnique({ where: { id: r.targetId }, include: { sellerPayoutAccount: true } });
      if (!user || user.role !== "SELLER") throw notFound();
      const contact = userPatchSchema.pick({ name: true, phone: true }).parse(Object.fromEntries(Object.entries(proposal).filter(([k]) => k === "name" || k === "phone")));
      if (contact.name !== undefined || contact.phone !== undefined) {
        // same data rule and audit shape as patchUser (ADMIN edit of an account's name / phone)
        const data: Prisma.UserUpdateInput = {};
        if (contact.name) data.name = contact.name;
        if (contact.phone !== undefined) data.phone = contact.phone || null;
        const after = await tx.user.update({ where: { id: user.id }, data });
        await writeAudit(tx, {
          actor, action: "user.update", targetType: "user", targetId: user.id,
          before: { status: user.status, name: user.name, phone: user.phone, lockedUntil: user.lockedUntil },
          after: { status: after.status, name: after.name, phone: after.phone, lockedUntil: after.lockedUntil, passwordReset: false, mustChangePassword: after.mustChangePassword, reason },
          ip: ipStr,
        });
      }
      if (SELLER_ACCOUNT_KEYS.some((k) => k in proposal)) {
        const cur = user.sellerPayoutAccount;
        const merged = Object.fromEntries(SELLER_ACCOUNT_KEYS.map((k) => [k, k in proposal ? proposal[k]! : (cur?.[k] ?? "")]));
        await applySellerAccount(tx, actor, user.id, sellerAccountSchema.parse(merged), ipStr);
      }
    }
    await writeAudit(tx, {
      actor, action: "partner_change.approve", targetType: "partner_change_request", targetId: r.id,
      before: { status: "PENDING" }, after: { status: "APPROVED", target: `${kind}:${r.targetId}`, proposed: maskedProposal(kind, proposal) }, ip,
    });
    // the full values (account included) were read and written
    await logPii(tx, actor, kind, r.targetId, Object.keys(proposal).includes("bankAccount") ? [...new Set([...Object.keys(proposal), ...ACCOUNT_PII])] : Object.keys(proposal), "admin.partner_changes.approve", ip);
    return { kind, targetId: r.targetId, queued };
  });
  if (res.queued) scheduleTranslationRun({ targetType: "office", targetId: res.targetId });
  return { id, status: "APPROVED" as const };
}

/** POST /api/admin/partner-changes/:id/reject {reason} — live data unchanged; the partner sees the reason */
export async function rejectChange(db: Db, actor: Actor, id: string, body: unknown, ip?: string) {
  assertReviewer(actor);
  const { reason } = rejectSchema.parse(body);
  await db.$transaction(async (tx) => {
    const r = await tx.partnerChangeRequest.findUnique({ where: { id } });
    if (!r) throw notFound();
    const u = await tx.partnerChangeRequest.updateMany({ where: { id, status: "PENDING" }, data: { status: "REJECTED", decidedBy: actor.id, decidedAt: new Date(), reason } });
    if (u.count !== 1) throw new ApiError(409, "STATUS_CHANGED", "이미 처리되었거나 취소된 요청입니다. 새로고침 후 다시 확인하세요.");
    await writeAudit(tx, { actor, action: "partner_change.reject", targetType: "partner_change_request", targetId: id, before: { status: "PENDING" }, after: { status: "REJECTED", reason, target: `${r.targetType}:${r.targetId}` }, ip });
  });
  return { id, status: "REJECTED" as const };
}
