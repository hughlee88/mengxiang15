/**
 * 여행 예약 실적 (owner decision 2026-12-09) — the travel agency records the result of its own travel inquiries; ADMIN
 * supervises and records the commission payment. Rules: src/server/travel/policy.ts.
 *
 *  create  — AGENCY (own agency's TOUR inquiry) or ADMIN: 예약 확정 = full prepayment (amount + payment date required).
 *            Freezes the product fee split (like orders) and the cancellation policy (setting travel.booking.policy);
 *            the inquiry becomes CONTRACTED (예약 확정).
 *  edit    — service date / people / amount / payment date / memo. AGENCY: until the commission is recorded as paid
 *            (then 409 COMMISSION_PAID_LOCKED). ADMIN: always; after payment a reason is required (audited).
 *  status  — CONFIRMED → COMPLETED (service date reached) | NO_SHOW (service date reached; nothing refunded) |
 *            CANCELLED (cancellation date ≤ service date, reason; refund computed by the policy snapshot; ADMIN may
 *            override the refund with a reason). ADMIN may move a booking back to CONFIRMED with a reason.
 *  paid    — ADMIN: one full payment record (date, amount = commission due, method, reference); ADMIN may undo it with
 *            a reason. Recorded payment locks the booking for the agency.
 *  overdue — daily job: unpaid commission of a FINAL booking (이용 완료 / 노쇼 / 취소) after the due date → notice to the
 *            agency + ADMIN once per KST day. A booking still CONFIRMED after its service date is not overdue (its
 *            commission is provisional): it gets a daily 결과 입력 필요 notice instead (owner decision 2026-12-10).
 * Every change is written to audit_logs (target travel_booking). Customer personal data is never part of a booking.
 */
import { z } from "zod";
import { moneyFromApi, moneyToApi } from "@/lib/money";
import { writeAudit } from "../audit";
import { ApiError, forbidden, notFound } from "../errors";
import { getDb, Prisma, type Db, type Tx } from "../db";
import { can } from "../rbac/permissions";
import { bookingScope, inquiryScope, type Actor } from "../rbac/ownership";
import { getSetting, getSettingRow } from "../settings";
import { freezeCommerceSnapshot } from "../commerce/orders";
import type { CommerceSnapshot } from "../commerce/split";
import { AccountKind } from "../db/generated/enums";
import { notifyTravelCommissionOverdue, notifyTravelResultNeeded } from "../notify/service";
import {
  bookingQty, cancellationRefund, commissionDueDate, commissionState, computeBookingCommission, isYmd, kstYmd, policyLines, resultNeeded,
  type CommissionResult, type TravelBookingStatusValue, type TravelPolicySnapshot,
} from "./policy";

type DbLike = Db | Tx;
const ZERO = BigInt(0);

const ymd = z.string().refine(isYmd, "YYYY-MM-DD");
const won = z.union([z.number(), z.string()]).transform((v, ctx) => {
  try {
    const b = moneyFromApi(v);
    if (b === null || b < ZERO) throw new Error("bad");
    return b;
  } catch {
    ctx.addIssue({ code: "custom", message: "금액은 0 이상의 원 단위 정수입니다." });
    return z.NEVER;
  }
});
const reason = z.string().trim().min(2).max(500);

export const createSchema = z
  .object({
    inquiryId: z.string().min(1).max(40),
    serviceDate: ymd,
    people: z.number().int().min(1).max(500),
    /** full trip price received from the customer (owner rule: full prepayment at 예약 확정) */
    amount: won,
    paymentReceivedOn: ymd,
    memo: z.string().trim().max(1000).optional(),
  })
  .strict();

export const updateSchema = z
  .object({
    serviceDate: ymd.optional(),
    people: z.number().int().min(1).max(500).optional(),
    amount: won.optional(),
    paymentReceivedOn: ymd.optional(),
    memo: z.string().trim().max(1000).optional(),
    /** ADMIN after the commission was recorded as paid: required */
    reason: reason.optional(),
  })
  .strict();

export const statusSchema = z
  .object({
    to: z.enum(["CONFIRMED", "COMPLETED", "CANCELLED", "NO_SHOW"]),
    /** CANCELLED: KST date of the cancellation (default today) */
    cancelledOn: ymd.optional(),
    /** CANCELLED: why (required); CONFIRMED (ADMIN undo) / after payment (ADMIN): required */
    reason: reason.optional(),
    /** CANCELLED, ADMIN only: refund different from the policy (reason required) */
    refundOverride: z.object({ amount: won, reason }).strict().optional(),
  })
  .strict();

export const paidSchema = z
  .object({
    paidOn: ymd,
    amount: won,
    method: z.enum(["TRANSFER", "CASH", "OTHER"]),
    reference: z.string().trim().max(200).optional(),
  })
  .strict();

export const unpaySchema = z.object({ reason }).strict();

export const listQuery = z.object({
  agencyId: z.string().max(40).optional(),
  /** service month YYYY-MM */
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional(),
  status: z.enum(["CONFIRMED", "COMPLETED", "CANCELLED", "NO_SHOW"]).optional(),
  commission: z.enum(["unpaid", "overdue", "provisional", "paid", "none"]).optional(),
  take: z.coerce.number().int().min(1).max(500).optional(),
});

const isSupervisor = (a: Actor) => can(a.role, "travel_booking:supervise");
const ymdOf = (d: Date) => d.toISOString().slice(0, 10);
const dateOf = (s: string) => new Date(s + "T00:00:00.000Z");
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/** bank transfer guidance for agencies (business info has no bank account field → generic text) */
export const BANK_GUIDANCE = "플랫폼 계좌로 송금 후 운영자가 확인합니다. 송금할 때 받는 분 통장 표시에 예약번호(TB-…)를 적어 주세요. 계좌 정보는 운영자에게 위챗·전화로 확인하세요.";

// ───────────────────────────── load / serialize ─────────────────────────────

const include = { agency: { select: { id: true, name: true } }, travelProduct: { select: { unit: true } } } satisfies Prisma.TravelBookingInclude;
type BookingFull = Prisma.TravelBookingGetPayload<{ include: typeof include }>;

interface StoredLines {
  basis: CommissionResult["basis"];
  base: number;
  agencyNet: number;
  lines: { partyCode: string; partyName: string; accountKind: string | null; accountId: string | null; mode: string | null; valueBp: number | null; amount: number; vatAmount: number; agency: boolean; capped: boolean; note: string | null }[];
}

function storeLines(c: CommissionResult): StoredLines {
  return {
    basis: c.basis, base: moneyToApi(c.base), agencyNet: moneyToApi(c.agencyNet),
    lines: c.lines.map((l) => ({ partyCode: l.partyCode, partyName: l.partyName, accountKind: l.accountKind, accountId: l.accountId, mode: l.mode, valueBp: l.valueBp, amount: moneyToApi(l.amount), vatAmount: moneyToApi(l.vatAmount), agency: l.agency, capped: l.capped, note: l.note })),
  };
}

export function serializeBooking(b: BookingFull, actor: Actor, today: string) {
  const policy = b.policySnapshot as unknown as TravelPolicySnapshot;
  const stored = b.commissionLines as unknown as StoredLines;
  const paid = b.commissionPaidAt !== null;
  const sup = isSupervisor(actor);
  const state = commissionState({ status: b.status, due: b.commissionDue, paid, dueDate: ymdOf(b.dueDate), today });
  const serviceReached = today >= ymdOf(b.serviceDate);
  const canAct = sup || !paid;
  return {
    id: b.id,
    bookingNo: b.bookingNo,
    inquiryId: b.inquiryId,
    travelProductId: b.travelProductId,
    itemTitle: b.itemTitle,
    agency: { id: b.agency.id, name: b.agency.name },
    status: b.status,
    serviceDate: ymdOf(b.serviceDate),
    people: b.people,
    amount: moneyToApi(b.amount),
    paymentReceivedOn: ymdOf(b.paymentReceivedOn),
    refundAmount: moneyToApi(b.refundAmount),
    keptAmount: moneyToApi(b.keptAmount),
    refundOverrideReason: b.refundOverrideReason,
    memo: b.memo,
    cancelledOn: b.cancelledOn ? ymdOf(b.cancelledOn) : null,
    cancelReason: b.cancelReason,
    completedAt: iso(b.completedAt),
    noShowAt: iso(b.noShowAt),
    confirmedAt: iso(b.confirmedAt),
    /** 결과 입력 필요: still 예약 확정 after the service date (KST) */
    resultNeeded: resultNeeded({ status: b.status, serviceDate: ymdOf(b.serviceDate), today }),
    policy: { tiers: policy.tiers, forfeitPlatformBp: policy.forfeitPlatformBp, textKo: policyLines(policy, "ko") },
    commission: {
      basis: stored.basis,
      base: stored.base,
      due: moneyToApi(b.commissionDue),
      agencyNet: stored.agencyNet,
      // payee accounts of other parties are internal (ADMIN only)
      lines: stored.lines.map((l) => (sup ? l : { ...l, accountKind: null, accountId: null })),
      dueDate: ymdOf(b.dueDate),
      state,
      paid: paid
        ? { on: b.commissionPaidOn ? ymdOf(b.commissionPaidOn) : null, amount: moneyToApi(b.commissionPaidAmount), method: b.commissionPaidMethod, reference: b.commissionPaidRef, at: iso(b.commissionPaidAt) }
        : null,
      /** the recorded payment no longer matches the commission (ADMIN correction after payment) */
      mismatch: paid && b.commissionPaidAmount !== null && b.commissionPaidAmount !== b.commissionDue,
    },
    /** the agency can no longer change anything (commission recorded as paid) */
    locked: paid && !sup,
    can: {
      edit: canAct,
      complete: canAct && b.status === "CONFIRMED" && serviceReached,
      noShow: canAct && b.status === "CONFIRMED" && serviceReached,
      cancel: canAct && b.status === "CONFIRMED",
      reopen: sup && b.status !== "CONFIRMED",
      markPaid: sup && !paid && b.status !== "CONFIRMED" && b.commissionDue > ZERO,
      unpay: sup && paid,
      overrideRefund: sup,
    },
    createdAt: iso(b.createdAt),
    updatedAt: iso(b.updatedAt),
  };
}
export type BookingView = ReturnType<typeof serializeBooking>;

async function loadScoped(db: DbLike, actor: Actor, id: string): Promise<BookingFull> {
  if (!can(actor.role, "travel_booking:read")) throw forbidden();
  const b = await db.travelBooking.findFirst({ where: { AND: [{ id }, bookingScope(actor) as Prisma.TravelBookingWhereInput] }, include });
  if (!b) throw notFound();
  return b;
}

// ───────────────────────────── computation ─────────────────────────────

interface Computed {
  refund: bigint;
  kept: bigint;
  commission: CommissionResult;
  dueDate: string;
}

function compute(
  b: { status: TravelBookingStatusValue; amount: bigint; serviceDate: string; cancelledOn: string | null; people: number; agencyId: string; snap: CommerceSnapshot; policy: TravelPolicySnapshot; unit: string | null },
  refundOverride: bigint | null,
): Computed {
  let refund = ZERO;
  if (b.status === "CANCELLED") {
    if (!b.cancelledOn) throw new ApiError(400, "CANCEL_DATE_REQUIRED", "취소일을 입력하세요.");
    if (b.cancelledOn > b.serviceDate) throw new ApiError(409, "CANCEL_AFTER_SERVICE", "이용일이 지난 뒤의 취소는 노쇼로 처리하세요.");
    refund = refundOverride ?? cancellationRefund(b.policy, b.amount, b.cancelledOn, b.serviceDate).refund;
    if (refund > b.amount) throw new ApiError(400, "REFUND_TOO_LARGE", "환불액이 받은 금액보다 클 수 없습니다.");
  }
  const kept = b.amount - refund;
  const commission = computeBookingCommission(b.snap, b.status, kept, bookingQty(b.unit, b.people), b.policy.forfeitPlatformBp, b.agencyId);
  return { refund, kept, commission, dueDate: commissionDueDate(b.status, b.serviceDate, b.cancelledOn) };
}

function computedData(c: Computed) {
  return {
    refundAmount: c.refund, keptAmount: c.kept, commissionDue: c.commission.due,
    commissionLines: storeLines(c.commission) as unknown as Prisma.InputJsonValue, dueDate: dateOf(c.dueDate),
  };
}

const auditState = (b: { status: string; serviceDate: Date; people: number; amount: bigint; paymentReceivedOn: Date; refundAmount: bigint; keptAmount: bigint; commissionDue: bigint; dueDate: Date; memo: string; cancelledOn: Date | null; refundOverrideReason: string | null }) => ({
  status: b.status, serviceDate: ymdOf(b.serviceDate), people: b.people, amount: b.amount, paymentReceivedOn: ymdOf(b.paymentReceivedOn), refundAmount: b.refundAmount,
  keptAmount: b.keptAmount, commissionDue: b.commissionDue, dueDate: ymdOf(b.dueDate), memo: b.memo, cancelledOn: b.cancelledOn ? ymdOf(b.cancelledOn) : null, refundOverrideReason: b.refundOverrideReason,
});

function assertNotFutureDay(d: string, today: string, code: string, label: string) {
  if (d > today) throw new ApiError(400, code, `${label}은(는) 오늘(한국 시간) 이후일 수 없습니다.`, { today });
}

// ───────────────────────────── create ─────────────────────────────

/** POST /api/travel-bookings — 예약 확정 (AGENCY own inquiry / ADMIN) */
export async function createBooking(db: Db, actor: Actor, body: unknown, ip?: string | null, now = new Date()) {
  if (!can(actor.role, "travel_booking:record")) throw forbidden();
  const b = createSchema.parse(body);
  const today = kstYmd(now);
  assertNotFutureDay(b.paymentReceivedOn, today, "PAYMENT_DATE_IN_FUTURE", "입금일");
  if (b.amount <= ZERO) throw new ApiError(400, "AMOUNT_REQUIRED", "고객에게 받은 여행 대금 전액을 입력하세요 (예약 확정 = 전액 선결제).");
  const id = await db.$transaction(
    async (tx) => {
      // inquiry: AGENCY → own agency's travel inquiries only (404 otherwise); ADMIN → any
      const inq = await tx.inquiry.findFirst({ where: { AND: [{ id: b.inquiryId }, (actor.role === "ADMIN" ? {} : inquiryScope(actor)) as Prisma.InquiryWhereInput] } });
      if (!inq) throw notFound("문의를 찾을 수 없습니다.");
      if (inq.kind !== "TOUR" || inq.targetType !== "travel_product" || !inq.targetId || !inq.agencyId)
        throw new ApiError(409, "NOT_AGENCY_TRAVEL_INQUIRY", "여행사가 직접 응대하는 여행 상품 문의에만 예약 실적을 입력합니다.");
      if (inq.status === "CLOSED") throw new ApiError(409, "INQUIRY_CLOSED", "종료된 문의입니다. 먼저 문의를 다시 열어 주세요.");
      if (await tx.travelBooking.findUnique({ where: { inquiryId: inq.id }, select: { id: true } })) throw new ApiError(409, "BOOKING_EXISTS", "이 문의에는 이미 예약 실적이 있습니다.");
      const product = await tx.travelProduct.findUnique({ where: { id: inq.targetId }, select: { id: true, unit: true } });
      if (!product) throw new ApiError(404, "ITEM_NOT_FOUND", "여행 상품을 찾을 수 없습니다.");
      const { version, snap } = await freezeCommerceSnapshot(
        tx, "TRAVEL_PRODUCT", product.id, { storeId: inq.storeId, interpreterId: inq.interpreterId, supplier: { accountKind: AccountKind.AGENCY, accountId: inq.agencyId } }, now,
      );
      const row = await getSettingRow(tx, "travel.booking.policy", now);
      const pv = await getSetting(tx, "travel.booking.policy", now);
      const policy: TravelPolicySnapshot = { ...pv, settingId: row!.id, effectiveFrom: row!.effectiveFrom.toISOString() };
      const c = compute({ status: "CONFIRMED", amount: b.amount, serviceDate: b.serviceDate, cancelledOn: null, people: b.people, agencyId: inq.agencyId, snap, policy, unit: product.unit }, null);
      const title = (await tx.contentI18n.findUnique({ where: { ownerType_ownerId_lang: { ownerType: "TRAVEL_PRODUCT", ownerId: product.id, lang: "ko" } }, select: { title: true } }))?.title ?? "";
      const created = await tx.travelBooking.create({
        data: {
          inquiryId: inq.id, travelProductId: product.id, agencyId: inq.agencyId, itemTitle: title, status: "CONFIRMED", serviceDate: dateOf(b.serviceDate), people: b.people,
          amount: b.amount, paymentReceivedOn: dateOf(b.paymentReceivedOn), policySnapshot: policy as unknown as Prisma.InputJsonValue, memo: b.memo ?? "",
          feeSplitVersionId: version.id, feeSplitSnapshot: snap as unknown as Prisma.InputJsonValue, confirmedAt: now, confirmedBy: actor.id, ...computedData(c),
        },
      });
      // inquiry → 예약 확정 (CONTRACTED); the first contact is implied
      const u = await tx.inquiry.updateMany({
        where: { id: inq.id, updatedAt: inq.updatedAt },
        data: { status: "CONTRACTED", contractedAt: now, ...(inq.firstResponseAt ? {} : { firstResponseAt: now, firstResponseBy: actor.id }) },
      });
      if (u.count !== 1) throw new ApiError(409, "STATUS_CHANGED", "다른 사용자가 먼저 처리했습니다. 새로고침 후 다시 시도하세요.");
      if (inq.status !== "CONTRACTED")
        await tx.inquiryStatusHistory.create({ data: { inquiryId: inq.id, from: inq.status, to: "CONTRACTED", changedBy: actor.id, note: `예약 확정 ${created.bookingNo}`, at: now } });
      await writeAudit(tx, {
        actor, action: "travel_booking.create", targetType: "travel_booking", targetId: created.id,
        after: { bookingNo: created.bookingNo, inquiryId: inq.id, ...auditState(created), feeSplitVersionId: version.id, policySettingId: policy.settingId }, ip,
      });
      return created.id;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
  return getBooking(db, actor, id, now);
}

// ───────────────────────────── read ─────────────────────────────

/** GET /api/travel-bookings/:id (+ change history from the audit log) */
export async function getBooking(db: Db, actor: Actor, id: string, now = new Date()) {
  const b = await loadScoped(db, actor, id);
  const logs = await db.auditLog.findMany({ where: { targetType: "travel_booking", targetId: id }, orderBy: { at: "asc" }, take: 200 });
  const userIds = [...new Set(logs.map((l) => l.actorId).filter((x): x is string => !!x))];
  const names = new Map((userIds.length ? await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, role: true } }) : []).map((u) => [u.id, u]));
  return {
    ...serializeBooking(b, actor, kstYmd(now)),
    history: logs.map((l) => {
      const after = (l.after ?? {}) as Record<string, unknown>;
      return { action: l.action, at: l.at.toISOString(), by: l.actorId ? { name: names.get(l.actorId)?.name ?? "", role: l.actorRole } : null, reason: typeof after.reason === "string" ? after.reason : null };
    }),
    bankGuidance: BANK_GUIDANCE,
  };
}

/** GET /api/travel-bookings — ADMIN: all (filters agency / service month / status / commission); AGENCY: own agency */
export async function listBookings(db: Db, actor: Actor, raw: unknown, now = new Date()) {
  if (!can(actor.role, "travel_booking:read")) throw forbidden();
  const q = listQuery.parse(raw);
  const sup = isSupervisor(actor);
  if (q.agencyId && !sup) throw forbidden("이 필터는 운영자만 쓸 수 있습니다.");
  const today = kstYmd(now);
  const and: Prisma.TravelBookingWhereInput[] = [bookingScope(actor) as Prisma.TravelBookingWhereInput];
  if (q.agencyId) and.push({ agencyId: q.agencyId });
  if (q.status) and.push({ status: q.status });
  if (q.month) {
    const [y, m] = q.month.split("-").map(Number) as [number, number];
    and.push({ serviceDate: { gte: new Date(Date.UTC(y, m - 1, 1)), lt: new Date(Date.UTC(y, m, 1)) } });
  }
  if (q.commission === "paid") and.push({ commissionPaidAt: { not: null } });
  if (q.commission === "none") and.push({ commissionPaidAt: null, commissionDue: 0 });
  // unpaid / overdue: final bookings only; a CONFIRMED booking's commission is provisional (2026-12-10)
  if (q.commission === "unpaid") and.push({ commissionPaidAt: null, commissionDue: { gt: 0 }, status: { in: [...FINAL_STATUSES] } });
  if (q.commission === "overdue") and.push({ commissionPaidAt: null, commissionDue: { gt: 0 }, status: { in: [...FINAL_STATUSES] }, dueDate: { lt: dateOf(today) } });
  if (q.commission === "provisional") and.push({ commissionPaidAt: null, commissionDue: { gt: 0 }, status: "CONFIRMED" });
  const rows = await db.travelBooking.findMany({ where: { AND: and }, include, orderBy: [{ dueDate: "asc" }, { bookingNo: "asc" }], take: q.take ?? 500 });
  const items = rows.map((b) => serializeBooking(b, actor, today));
  const sum = (f: (i: BookingView) => number) => items.reduce((a, i) => a + f(i), 0);
  const agencies = sup ? await db.agency.findMany({ select: { id: true, name: true, active: true }, orderBy: { name: "asc" } }) : null;
  return {
    today,
    items,
    totals: {
      count: items.length,
      amount: sum((i) => i.amount),
      refund: sum((i) => i.refundAmount),
      kept: sum((i) => i.keptAmount),
      /** commission of final bookings (이용 완료 / 노쇼 / 취소) — what is actually owed */
      commissionDue: sum((i) => (i.status === "CONFIRMED" ? 0 : i.commission.due)),
      paid: sum((i) => (i.commission.paid ? (i.commission.paid.amount ?? 0) : 0)),
      unpaid: sum((i) => (i.commission.state === "UNPAID" || i.commission.state === "OVERDUE" ? i.commission.due : 0)),
      overdue: sum((i) => (i.commission.state === "OVERDUE" ? i.commission.due : 0)),
      overdueCount: items.filter((i) => i.commission.state === "OVERDUE").length,
      /** 예상 수수료: bookings still 예약 확정 (not owed yet, never overdue) */
      provisional: sum((i) => (i.commission.state === "PROVISIONAL" ? i.commission.due : 0)),
      provisionalCount: items.filter((i) => i.commission.state === "PROVISIONAL").length,
      /** 결과 입력 필요: still 예약 확정 after the service date */
      resultNeededCount: items.filter((i) => i.resultNeeded).length,
    },
    agencies,
    bankGuidance: BANK_GUIDANCE,
  };
}

// ───────────────────────────── edit / status ─────────────────────────────

function snapOf(b: BookingFull) {
  return { snap: b.feeSplitSnapshot as unknown as CommerceSnapshot, policy: b.policySnapshot as unknown as TravelPolicySnapshot, unit: b.travelProduct.unit };
}

function assertWritable(actor: Actor, b: BookingFull, reasonGiven: string | undefined) {
  if (!can(actor.role, "travel_booking:record")) throw forbidden();
  if (b.commissionPaidAt === null) return;
  if (!isSupervisor(actor)) throw new ApiError(409, "COMMISSION_PAID_LOCKED", "수수료 납부가 확인된 실적은 고칠 수 없습니다. 정정이 필요하면 운영자에게 요청하세요.");
  if (!reasonGiven) throw new ApiError(400, "REASON_REQUIRED", "수수료 납부 후 정정은 사유를 입력해야 합니다.");
}

async function guardedUpdate(tx: Tx, b: BookingFull, data: Prisma.TravelBookingUncheckedUpdateManyInput) {
  const u = await tx.travelBooking.updateMany({ where: { id: b.id, updatedAt: b.updatedAt }, data });
  if (u.count !== 1) throw new ApiError(409, "STATUS_CHANGED", "다른 사용자가 먼저 처리했습니다. 새로고침 후 다시 시도하세요.");
}

/** PATCH /api/travel-bookings/:id {serviceDate?, people?, amount?, paymentReceivedOn?, memo?, reason?} */
export async function updateBooking(db: Db, actor: Actor, id: string, body: unknown, ip?: string | null, now = new Date()) {
  const p = updateSchema.parse(body);
  const today = kstYmd(now);
  await db.$transaction(
    async (tx) => {
      const b = await loadScoped(tx, actor, id);
      assertWritable(actor, b, p.reason);
      if (p.paymentReceivedOn) assertNotFutureDay(p.paymentReceivedOn, today, "PAYMENT_DATE_IN_FUTURE", "입금일");
      if (p.amount !== undefined && p.amount <= ZERO) throw new ApiError(400, "AMOUNT_REQUIRED", "받은 여행 대금은 0보다 커야 합니다.");
      const serviceDate = p.serviceDate ?? ymdOf(b.serviceDate);
      if (b.status !== "CONFIRMED" && b.status !== "CANCELLED" && p.serviceDate && p.serviceDate > today) throw new ApiError(409, "SERVICE_DATE_NOT_REACHED", "이용 완료·노쇼 실적의 이용일은 오늘 이후일 수 없습니다.");
      const amount = p.amount ?? b.amount;
      const people = p.people ?? b.people;
      // an ADMIN refund override is kept as is unless the amount changes (then the policy applies again)
      const keepOverride = b.refundOverrideReason !== null && p.amount === undefined;
      const c = compute(
        { status: b.status, amount, serviceDate, cancelledOn: b.cancelledOn ? ymdOf(b.cancelledOn) : null, people, agencyId: b.agencyId, ...snapOf(b) },
        keepOverride ? b.refundAmount : null,
      );
      const data = {
        serviceDate: dateOf(serviceDate), people, amount, paymentReceivedOn: p.paymentReceivedOn ? dateOf(p.paymentReceivedOn) : b.paymentReceivedOn, memo: p.memo ?? b.memo,
        refundOverrideReason: keepOverride ? b.refundOverrideReason : null, ...computedData(c),
      };
      await guardedUpdate(tx, b, data);
      await writeAudit(tx, { actor, action: "travel_booking.update", targetType: "travel_booking", targetId: id, before: auditState(b), after: { ...auditState({ ...b, ...data, status: b.status, cancelledOn: b.cancelledOn }), reason: p.reason ?? null }, ip });
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
  return getBooking(db, actor, id, now);
}

/** POST /api/travel-bookings/:id/status {to, cancelledOn?, reason?, refundOverride?} */
export async function changeBookingStatus(db: Db, actor: Actor, id: string, body: unknown, ip?: string | null, now = new Date()) {
  const p = statusSchema.parse(body);
  const today = kstYmd(now);
  const sup = isSupervisor(actor);
  await db.$transaction(
    async (tx) => {
      const b = await loadScoped(tx, actor, id);
      assertWritable(actor, b, p.reason);
      if (p.refundOverride && !sup) throw forbidden("환불액 예외 처리는 운영자만 할 수 있습니다.");
      if (p.refundOverride && p.to !== "CANCELLED") throw new ApiError(400, "OVERRIDE_CANCEL_ONLY", "환불액 예외는 취소에만 씁니다.");
      const serviceDate = ymdOf(b.serviceDate);
      if (p.to === "CONFIRMED") {
        if (!sup) throw forbidden("예약 확정으로 되돌리기는 운영자만 할 수 있습니다.");
        if (!p.reason) throw new ApiError(400, "REASON_REQUIRED", "되돌리는 사유를 입력하세요.");
        if (b.status === "CONFIRMED") throw new ApiError(409, "NO_CHANGE", "이미 예약 확정 상태입니다.");
      } else if (b.status !== "CONFIRMED") {
        throw new ApiError(409, "INVALID_TRANSITION", "예약 확정 상태에서만 바꿀 수 있습니다.", { from: b.status, to: p.to });
      }
      if ((p.to === "COMPLETED" || p.to === "NO_SHOW") && today < serviceDate)
        throw new ApiError(409, "SERVICE_DATE_NOT_REACHED", "이용일(한국 시간)이 되어야 이용 완료·노쇼로 처리할 수 있습니다.", { serviceDate, today });
      let cancelledOn: string | null = null;
      if (p.to === "CANCELLED") {
        if (!p.reason) throw new ApiError(400, "REASON_REQUIRED", "취소 사유를 입력하세요.");
        cancelledOn = p.cancelledOn ?? today;
        assertNotFutureDay(cancelledOn, today, "CANCEL_DATE_IN_FUTURE", "취소일");
        if (p.refundOverride && p.refundOverride.amount > b.amount) throw new ApiError(400, "REFUND_TOO_LARGE", "환불액이 받은 금액보다 클 수 없습니다.");
      }
      const to = p.to as TravelBookingStatusValue;
      const c = compute({ status: to, amount: b.amount, serviceDate, cancelledOn, people: b.people, agencyId: b.agencyId, ...snapOf(b) }, p.refundOverride?.amount ?? null);
      const data: Prisma.TravelBookingUncheckedUpdateManyInput = {
        status: to, ...computedData(c),
        refundOverrideReason: p.refundOverride ? p.refundOverride.reason : null,
        completedAt: to === "COMPLETED" ? now : null, completedBy: to === "COMPLETED" ? actor.id : null,
        noShowAt: to === "NO_SHOW" ? now : null,
        cancelledOn: cancelledOn ? dateOf(cancelledOn) : null, cancelledBy: to === "CANCELLED" ? actor.id : null, cancelReason: to === "CANCELLED" ? p.reason! : null,
      };
      await guardedUpdate(tx, b, data);
      await writeAudit(tx, {
        actor, action: `travel_booking.status.${to.toLowerCase()}`, targetType: "travel_booking", targetId: id, before: auditState(b),
        after: { status: to, cancelledOn, refundAmount: c.refund, keptAmount: c.kept, commissionDue: c.commission.due, basis: c.commission.basis, dueDate: c.dueDate, reason: p.reason ?? null, refundOverride: p.refundOverride ?? null }, ip,
      });
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
  return getBooking(db, actor, id, now);
}

// ───────────────────────────── commission payment (ADMIN) ─────────────────────────────

/** POST /api/admin/travel-bookings/:id/commission-paid {paidOn, amount, method, reference?} — full payment only */
export async function markCommissionPaid(db: Db, actor: Actor, id: string, body: unknown, ip?: string | null, now = new Date()) {
  if (!isSupervisor(actor)) throw forbidden();
  const p = paidSchema.parse(body);
  assertNotFutureDay(p.paidOn, kstYmd(now), "PAID_DATE_IN_FUTURE", "수령일");
  await db.$transaction(
    async (tx) => {
      const b = await loadScoped(tx, actor, id);
      if (b.commissionPaidAt) throw new ApiError(409, "ALREADY_PAID", "이미 수수료 수령이 기록되어 있습니다.");
      if (b.status === "CONFIRMED") throw new ApiError(409, "BOOKING_NOT_FINAL", "이용 완료·취소·노쇼 처리 뒤에 수수료 수령을 기록하세요.");
      if (b.commissionDue === ZERO) throw new ApiError(409, "NOTHING_DUE", "받을 수수료가 없습니다 (전액 환불).");
      if (p.amount !== b.commissionDue) throw new ApiError(400, "AMOUNT_MISMATCH", "수령액은 수수료 전액과 같아야 합니다 (부분 납부는 기록하지 않습니다).", { due: moneyToApi(b.commissionDue) });
      await guardedUpdate(tx, b, {
        commissionPaidOn: dateOf(p.paidOn), commissionPaidAmount: p.amount, commissionPaidMethod: p.method, commissionPaidRef: p.reference ?? null, commissionPaidBy: actor.id, commissionPaidAt: now,
      });
      await writeAudit(tx, { actor, action: "travel_booking.commission.paid", targetType: "travel_booking", targetId: id, after: { paidOn: p.paidOn, amount: p.amount, method: p.method, reference: p.reference ?? null }, ip });
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
  return getBooking(db, actor, id, now);
}

/** POST /api/admin/travel-bookings/:id/commission-unpaid {reason} — undo a wrong payment record (ADMIN) */
export async function unmarkCommissionPaid(db: Db, actor: Actor, id: string, body: unknown, ip?: string | null, now = new Date()) {
  if (!isSupervisor(actor)) throw forbidden();
  const p = unpaySchema.parse(body);
  await db.$transaction(async (tx) => {
    const b = await loadScoped(tx, actor, id);
    if (!b.commissionPaidAt) throw new ApiError(409, "NOT_PAID", "수수료 수령 기록이 없습니다.");
    await guardedUpdate(tx, b, { commissionPaidOn: null, commissionPaidAmount: null, commissionPaidMethod: null, commissionPaidRef: null, commissionPaidBy: null, commissionPaidAt: null });
    await writeAudit(tx, {
      actor, action: "travel_booking.commission.unpaid", targetType: "travel_booking", targetId: id,
      before: { paidOn: b.commissionPaidOn ? ymdOf(b.commissionPaidOn) : null, amount: b.commissionPaidAmount, method: b.commissionPaidMethod, reference: b.commissionPaidRef }, after: { reason: p.reason }, ip,
    });
  });
  return getBooking(db, actor, id, now);
}

// ───────────────────────────── daily overdue / result-needed jobs ─────────────────────────────

/** a recorded result: only these bookings have a commission that can be overdue */
export const FINAL_STATUSES = ["COMPLETED", "NO_SHOW", "CANCELLED"] as const;

/**
 * Unpaid commission of a FINAL booking (이용 완료 / 노쇼 / 취소) after its due date → TRAVEL_COMMISSION_OVERDUE_V1 to the
 * agency + ADMIN users, once per booking per KST day (overdue_notified_on is claimed atomically, so parallel workers
 * never send twice). CONFIRMED bookings are excluded (provisional commission) — see runTravelResultNeeded.
 */
export async function runTravelCommissionOverdue(opts: { db?: Db; now?: Date; limit?: number } = {}): Promise<{ overdue: number; notified: number }> {
  const db = opts.db ?? getDb();
  const now = opts.now ?? new Date();
  const today = dateOf(kstYmd(now));
  const due = await db.travelBooking.findMany({
    where: {
      status: { in: [...FINAL_STATUSES] }, commissionPaidAt: null, commissionDue: { gt: 0 }, dueDate: { lt: today },
      OR: [{ overdueNotifiedOn: null }, { overdueNotifiedOn: { lt: today } }],
    },
    include: { agency: { select: { name: true } } },
    orderBy: { dueDate: "asc" },
    take: Math.min(Math.max(opts.limit ?? 200, 1), 1000),
  });
  let notified = 0;
  for (const b of due) {
    const done = await db.$transaction(async (tx) => {
      const c = await tx.travelBooking.updateMany({
        where: { id: b.id, status: { in: [...FINAL_STATUSES] }, commissionPaidAt: null, overdueNotifiedOn: b.overdueNotifiedOn },
        data: { overdueNotifiedOn: today },
      });
      if (c.count !== 1) return false;
      await notifyTravelCommissionOverdue(tx, {
        id: b.id, bookingNo: b.bookingNo, agencyId: b.agencyId, agencyName: b.agency.name, title: b.itemTitle, serviceDate: ymdOf(b.serviceDate),
        due: moneyToApi(b.commissionDue), dueDate: ymdOf(b.dueDate), day: ymdOf(today),
      });
      return true;
    });
    if (done) notified++;
  }
  return { overdue: due.length, notified };
}

/**
 * 결과 입력 필요: bookings still 예약 확정 (CONFIRMED) whose service date has passed (from service date + 1, KST) →
 * TRAVEL_RESULT_NEEDED_V1 to the agency + ADMIN users, once per booking per KST day (result_notified_on is claimed
 * atomically, so parallel workers never send twice). No customer data in the notice.
 */
export async function runTravelResultNeeded(opts: { db?: Db; now?: Date; limit?: number } = {}): Promise<{ pending: number; notified: number }> {
  const db = opts.db ?? getDb();
  const now = opts.now ?? new Date();
  const today = dateOf(kstYmd(now));
  const rows = await db.travelBooking.findMany({
    where: { status: "CONFIRMED", serviceDate: { lt: today }, OR: [{ resultNotifiedOn: null }, { resultNotifiedOn: { lt: today } }] },
    include: { agency: { select: { name: true } } },
    orderBy: [{ serviceDate: "asc" }, { bookingNo: "asc" }],
    take: Math.min(Math.max(opts.limit ?? 200, 1), 1000),
  });
  let notified = 0;
  for (const b of rows) {
    const done = await db.$transaction(async (tx) => {
      const c = await tx.travelBooking.updateMany({
        where: { id: b.id, status: "CONFIRMED", serviceDate: { lt: today }, resultNotifiedOn: b.resultNotifiedOn },
        data: { resultNotifiedOn: today },
      });
      if (c.count !== 1) return false;
      await notifyTravelResultNeeded(tx, {
        id: b.id, bookingNo: b.bookingNo, agencyId: b.agencyId, agencyName: b.agency.name, title: b.itemTitle, serviceDate: ymdOf(b.serviceDate), day: ymdOf(today),
      });
      return true;
    });
    if (done) notified++;
  }
  return { pending: rows.length, notified };
}

// ───────────────────────────── platform revenue (commerce settlement screen) ─────────────────────────────

/**
 * Platform's own commission from agency travel bookings, by month (YYYY-MM, KST), VAT excluded — the revenue figure next
 * to the shop fees. Month = service date (COMPLETED / NO_SHOW) or cancellation date (CANCELLED), i.e. the month the
 * commission arises (due date − 1). Only final bookings count (CONFIRMED = not yet decided). Platform part = lines not
 * owed to/kept by the agency and not paid on to another account (QR store, interpreter …).
 */
export async function travelCommissionByMonth(db: Db, fromMonth: string, toMonth: string): Promise<Map<string, { commission: bigint; vat: bigint; count: number }>> {
  const from = dateOf(`${fromMonth}-01`);
  const [y, m] = toMonth.split("-").map(Number);
  const end = new Date(Date.UTC(y, m, 1)); // first day after toMonth
  const rows = await db.travelBooking.findMany({
    where: {
      OR: [
        { status: { in: ["COMPLETED", "NO_SHOW"] }, serviceDate: { gte: from, lt: end } },
        { status: "CANCELLED", cancelledOn: { gte: from, lt: end } },
      ],
    },
    select: { status: true, serviceDate: true, cancelledOn: true, commissionLines: true },
  });
  const out = new Map<string, { commission: bigint; vat: bigint; count: number }>();
  for (const b of rows) {
    const lines = (b.commissionLines as unknown as StoredLines | null)?.lines ?? [];
    const own = lines.filter((l) => !l.agency && !l.accountId);
    if (!own.length) continue;
    const month = ymdOf(b.status === "CANCELLED" && b.cancelledOn ? b.cancelledOn : b.serviceDate).slice(0, 7);
    const x = out.get(month) ?? { commission: BigInt(0), vat: BigInt(0), count: 0 };
    for (const l of own) {
      x.commission += BigInt(l.amount);
      x.vat += BigInt(l.vatAmount);
    }
    x.count += 1;
    out.set(month, x);
  }
  return out;
}
