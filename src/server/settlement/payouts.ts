/**
 * Monthly closing (월 결산) and payouts of real-estate fee shares (HANDOFF 2.3: 매월 말 당월 실적 합산 → 익월 5일 이전 지급).
 *
 *  - A share is payable when its contract is ADMIN-confirmed, live, its fee is computed (status OK), the payee account is
 *    resolved, and its settlement basis is set: AD_FEE shares (광고료, 2026-12-12) — the date the ad fee + VAT was fully
 *    paid (adFeePaidInFullOn, a KST date: the receipt that completed the total), settlement month = its month; legacy shares — paymentCompletedAt, month = its KST month.
 *  - closeMonth(month): one payout per (party type, account) with all payable unpaid shares of that month. Refused when
 *    the month is already closed (409 MONTH_ALREADY_CLOSED) unless `reopen: true`, which deletes the month's PENDING
 *    payouts and rebuilds them (PAID payouts and their shares stay; a key already paid gets a payout with seq + 1).
 *  - payPayout: PENDING → PAID (final; DB trigger). Shares in a payout are locked (DB trigger), and the contract's
 *    paymentCompletedAt can no longer change (submissions.ts).
 *  - Concurrency with a payment-time change (patchContractSubmission): both lock the contract_submissions row, then the
 *    fee_splits rows (FOR UPDATE, same order) inside SERIALIZABLE transactions, retried once on a serialization
 *    failure. DB guard: trigger fee_splits_payout_month (PAYOUT_MONTH_MISMATCH) — a share only enters a payout of the
 *    month of its contract's CURRENT basis (AD_FEE: ad_fee_paid_in_full_on, legacy: payment_completed_at); ad fee receipts can
 *    no longer be deleted once an AD_FEE share is in a payout (triggers ad_fee_receipts_guard, contract_submissions_ad_fee_payout_lock).
 */
import { z } from "zod";
import { moneyToApi } from "@/lib/money";
import { writeAudit } from "../audit";
import { ApiError, notFound } from "../errors";
import { Prisma, type Db, type Role, type Tx } from "../db";
import { withSerializationRetry } from "../db/retry";
import { getSetting } from "../settings";
import type { PartyResolver } from "../db/generated/enums";
import { RESOLVER_ACCOUNT_KIND, resolverHasNoAccount } from "./accounts";
import { kstDateRange } from "./ad-fee";
import { accountNames } from "./contract-settlement";
import { assertMonth, kstMonthRange, payoutDueDate } from "./months";
import { payeeBanks, type PayeeBankView } from "./payee-bank";

type Actor = { id: string; role: Role };

/** clock-skew tolerance for paidAt (technical, not a business value) */
const PAID_AT_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

export const closeBodySchema = z.object({ month: z.string(), reopen: z.boolean().optional() }).strict();
export const payBodySchema = z
  .object({ paidAt: z.iso.datetime({ offset: true }), bankRef: z.string().trim().min(1).max(100), memo: z.string().trim().max(500).optional() })
  .strict();

/**
 * Where-filter of payable shares (not yet in a payout) whose settlement basis lies in the KST period [start, end):
 * AD_FEE shares by the ad fee full-payment date, legacy shares by the payment completion time.
 */
export function payableShareWhere(start: Date, end: Date): Prisma.FeeSplitWhereInput {
  const live = { currentForInquiryId: { not: null } };
  return {
    payoutId: null,
    accountKind: { not: null },
    accountId: { not: null },
    amount: { gt: 0 },
    OR: [
      { fee: { status: "OK", side: "AD_FEE", contract: { ...live, submission: { is: { status: "CONFIRMED", adFeePaidInFullOn: kstDateRange(start, end) } } } } },
      { fee: { status: "OK", side: { not: "AD_FEE" }, contract: { ...live, submission: { is: { status: "CONFIRMED", paymentCompletedAt: { gte: start, lt: end } } } } } },
    ],
  };
}

/** Payable shares of the month WITHOUT a payee account although their resolver needs one (e.g. no interpreter assigned). */
export function unresolvedShareWhere(start: Date, end: Date): Prisma.FeeSplitWhereInput {
  const noAccount = (Object.keys(RESOLVER_ACCOUNT_KIND) as PartyResolver[]).filter((r) => resolverHasNoAccount(r));
  // note UNRESOLVED_TO_PLATFORM: kept by the platform (snapshot rule) — not "unresolved"
  return { ...payableShareWhere(start, end), accountKind: undefined, accountId: null, note: null, partyType: { resolver: { notIn: noAccount } } };
}

const payoutInclude = { partyType: { select: { code: true, nameKo: true } }, closing: { select: { month: true, closedAt: true } }, _count: { select: { feeSplits: true } } } satisfies Prisma.PayoutInclude;
type PayoutRow = Prisma.PayoutGetPayload<{ include: typeof payoutInclude }>;

export function serializePayout(p: PayoutRow, names: Map<string, string>, banks: Map<string, PayeeBankView> = new Map()) {
  return {
    id: p.id,
    month: p.month,
    seq: p.seq,
    partyTypeId: p.partyTypeId,
    partyCode: p.partyType.code,
    partyName: p.partyType.nameKo,
    accountKind: p.accountKind,
    accountId: p.accountId,
    accountName: names.get(`${p.accountKind}:${p.accountId}`) ?? null,
    /** where to send the money: REGISTERED (bank + number masked to the last 4 + holder) / MISSING (계좌 미등록) / EXTERNAL (앱 밖에서 관리) */
    bank: banks.get(`${p.accountKind}:${p.accountId}`) ?? ({ status: "MISSING" } as PayeeBankView),
    total: moneyToApi(p.total),
    shareCount: p._count.feeSplits,
    dueDate: p.dueDate.toISOString().slice(0, 10),
    status: p.status,
    paidAt: p.paidAt?.toISOString() ?? null,
    paidBy: p.paidBy,
    bankRef: p.bankRef,
    memo: p.memo,
    closingId: p.closingId,
    /** commerce monthly closing (쇼핑·여행) — null for real estate */
    commerceClosingId: p.commerceClosingId,
    createdAt: p.createdAt.toISOString(),
  };
}

/** POST /api/admin/settlement/close {month, reopen?} — ADMIN ("settlement:manage"). */
export async function closeMonth(db: Db, body: unknown, actor: Actor, ip?: string, now = new Date()) {
  const b = closeBodySchema.parse(body);
  const month = assertMonth(b.month);
  const { start, end } = kstMonthRange(month);
  if (now.getTime() < end.getTime()) throw new ApiError(409, "MONTH_NOT_ENDED", "끝나지 않은 달은 결산할 수 없습니다.", { month, endsAt: end.toISOString() });
  const dueDay = await getSetting(db, "payout.dueDay", now);
  const due = payoutDueDate(month, dueDay);

  const out = await withSerializationRetry(() => db.$transaction(
    async (tx) => {
      const closing = await tx.settlementClosing.findUnique({ where: { month } });
      if (closing && !b.reopen) {
        const count = await tx.payout.count({ where: { closingId: closing.id } });
        throw new ApiError(409, "MONTH_ALREADY_CLOSED", "이미 결산한 달입니다. 다시 결산하려면 reopen을 지정하세요.", { month, closedAt: closing.closedAt.toISOString(), payouts: count });
      }
      let removed = 0;
      if (closing) {
        const pending = await tx.payout.findMany({ where: { closingId: closing.id, status: "PENDING" }, select: { id: true } });
        const ids = pending.map((p) => p.id);
        if (ids.length) {
          await tx.feeSplit.updateMany({ where: { payoutId: { in: ids } }, data: { payoutId: null } });
          removed = (await tx.payout.deleteMany({ where: { id: { in: ids } } })).count;
        }
      }
      const c = closing
        ? await tx.settlementClosing.update({ where: { id: closing.id }, data: { reopenCount: { increment: 1 }, lastReopenAt: now, closedAt: now, closedBy: actor.id } })
        : await tx.settlementClosing.create({ data: { month, closedAt: now, closedBy: actor.id } });

      // lock the month's candidate submissions, then their open shares; re-read the shares by the CURRENT payment time
      const lockedIds = await lockMonthCandidates(tx, start, end);
      const shares = lockedIds.length
        ? await tx.feeSplit.findMany({ where: { AND: [payableShareWhere(start, end), { id: { in: lockedIds } }] }, select: { id: true, partyTypeId: true, accountKind: true, accountId: true, amount: true } })
        : [];
      const groups = new Map<string, typeof shares>();
      for (const s of shares) {
        const k = `${s.partyTypeId}|${s.accountKind}|${s.accountId}`;
        groups.set(k, [...(groups.get(k) ?? []), s]);
      }
      const created: string[] = [];
      for (const list of groups.values()) {
        const first = list[0]!;
        const total = list.reduce((a, s) => a + s.amount, BigInt(0));
        const prev = await tx.payout.aggregate({ where: { partyTypeId: first.partyTypeId, accountKind: first.accountKind!, accountId: first.accountId!, month }, _max: { seq: true } });
        const p = await tx.payout.create({
          data: {
            partyTypeId: first.partyTypeId, accountKind: first.accountKind!, accountId: first.accountId!, month, seq: (prev._max.seq ?? 0) + 1,
            closingId: c.id, total, dueDate: new Date(`${due.date}T00:00:00.000Z`), status: "PENDING",
          },
        });
        const u = await tx.feeSplit.updateMany({ where: { id: { in: list.map((s) => s.id) }, payoutId: null }, data: { payoutId: p.id } });
        if (u.count !== list.length) throw new ApiError(409, "RETRY", "동시에 처리된 요청이 있습니다. 다시 시도하세요.");
        created.push(p.id);
      }
      // shares of the month that cannot be paid (no payee account) — reported, not paid
      const unresolved = await tx.feeSplit.aggregate({
        where: unresolvedShareWhere(start, end),
        _count: { _all: true },
        _sum: { amount: true },
      });
      await writeAudit(tx, {
        actor, action: closing ? "settlement.month.reopen" : "settlement.month.close", targetType: "settlement_closing", targetId: c.id,
        after: { month, payouts: created.length, removedPendingPayouts: removed, dueDate: due.date }, ip,
      });
      return { closingId: c.id, created, removed, unresolved: { count: unresolved._count._all, amount: unresolved._sum.amount ?? BigInt(0) } };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  ));
  const payouts = await db.payout.findMany({ where: { closingId: out.closingId }, include: payoutInclude, orderBy: [{ partyType: { sort: "asc" } }, { accountKind: "asc" }, { accountId: "asc" }, { seq: "asc" }] });
  const names = await accountNames(db, payouts);
  const banks = await payeeBanks(db, payouts);
  const closing = await db.settlementClosing.findUniqueOrThrow({ where: { id: out.closingId } });
  return {
    month,
    reopened: out.removed > 0 || closing.reopenCount > 0,
    closing: serializeClosing(closing),
    dueDate: due.date,
    dueDateWeekend: due.weekend,
    dueDateNote: due.note,
    createdPayoutIds: out.created,
    removedPendingPayouts: out.removed,
    payouts: payouts.map((p) => serializePayout(p, names, banks)),
    /** payable shares of the month without a payee account (e.g. no interpreter assigned) — fix with a contract override */
    unresolvedShares: { count: out.unresolved.count, amount: moneyToApi(out.unresolved.amount) },
  };
}

/**
 * Locks (FOR UPDATE) the confirmed submissions paid / ad fee fully paid in [start, end) that still have shares outside a payout, then those
 * shares. Lock order submissions → fee_splits (same as patchContractSubmission). Returns the locked share ids.
 */
async function lockMonthCandidates(tx: Tx, start: Date, end: Date): Promise<string[]> {
  const subs = await tx.contractSubmission.findMany({
    where: {
      status: "CONFIRMED", contractId: { not: null }, OR: [{ paymentCompletedAt: { gte: start, lt: end } }, { adFeePaidInFullOn: kstDateRange(start, end) }],
      contract: { fees: { some: { splits: { some: { payoutId: null } } } } },
    },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  if (!subs.length) return [];
  const subIds = subs.map((x) => x.id);
  await tx.$queryRaw`SELECT "id" FROM "contract_submissions" WHERE "id" IN (${Prisma.join(subIds)}) ORDER BY "id" FOR UPDATE`;
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT fs."id" FROM "fee_splits" fs
      JOIN "brokerage_fees" bf ON bf."id" = fs."fee_id"
      JOIN "contract_submissions" cs ON cs."contract_id" = bf."contract_id"
    WHERE cs."id" IN (${Prisma.join(subIds)}) AND fs."payout_id" IS NULL
    ORDER BY fs."id" FOR UPDATE OF fs`;
  return rows.map((r) => r.id);
}

function serializeClosing(c: { id: string; month: string; closedAt: Date; closedBy: string; reopenCount: number; lastReopenAt: Date | null }) {
  return { id: c.id, month: c.month, closedAt: c.closedAt.toISOString(), closedBy: c.closedBy, reopenCount: c.reopenCount, lastReopenAt: c.lastReopenAt?.toISOString() ?? null };
}

/** POST /api/admin/payouts/:id/pay {paidAt, bankRef, memo?} — ADMIN. PENDING → PAID (final). */
export async function payPayout(db: Db, id: string, body: unknown, actor: Actor, ip?: string, now = new Date()) {
  const b = payBodySchema.parse(body);
  const paidAt = new Date(b.paidAt);
  if (paidAt.getTime() > now.getTime() + PAID_AT_FUTURE_TOLERANCE_MS) throw new ApiError(400, "PAID_AT_IN_FUTURE", "지급 시각은 미래일 수 없습니다.");
  await db.$transaction(async (tx) => {
    const p = await tx.payout.findUnique({ where: { id } });
    if (!p) throw notFound();
    if (p.status === "PAID") throw new ApiError(409, "PAYOUT_ALREADY_PAID", "이미 지급 처리된 건입니다.", { paidAt: p.paidAt?.toISOString() ?? null });
    if (p.status !== "PENDING") throw new ApiError(409, "PAYOUT_NOT_PENDING", "지급 대기 상태가 아닙니다.", { status: p.status });
    const u = await tx.payout.updateMany({ where: { id, status: "PENDING" }, data: { status: "PAID", paidAt, paidBy: actor.id, bankRef: b.bankRef, memo: b.memo ?? null } });
    if (u.count !== 1) throw new ApiError(409, "STATUS_CHANGED", "다른 사용자가 먼저 처리했습니다. 새로고침 후 다시 시도하세요.");
    // commerce payouts: the supplier statement paid by this payout becomes PAID (final)
    if (p.commerceClosingId) await tx.sellerSettlement.updateMany({ where: { payoutId: id, status: "CONFIRMED" }, data: { status: "PAID" } });
    await writeAudit(tx, { actor, action: "payout.pay", targetType: "payout", targetId: id, before: { status: p.status }, after: { status: "PAID", paidAt, bankRef: b.bankRef, memo: b.memo ?? null, total: p.total }, ip });
  });
  const row = await db.payout.findUniqueOrThrow({ where: { id }, include: payoutInclude });
  return serializePayout(row, await accountNames(db, [row]), await payeeBanks(db, [row]));
}

/** GET /api/admin/settlement/payouts?month=YYYY-MM — ADMIN. Payouts of the month + closing + payable shares not in a payout. */
export async function listPayouts(db: Db, q: { month?: string }) {
  const month = assertMonth(q.month);
  const { start, end } = kstMonthRange(month);
  const [closing, payouts, open, unresolved] = await Promise.all([
    db.settlementClosing.findUnique({ where: { month } }),
    db.payout.findMany({ where: { month, closingId: { not: null } }, include: payoutInclude, orderBy: [{ partyType: { sort: "asc" } }, { accountKind: "asc" }, { accountId: "asc" }, { seq: "asc" }] }),
    db.feeSplit.aggregate({ where: payableShareWhere(start, end), _count: { _all: true }, _sum: { amount: true } }),
    db.feeSplit.aggregate({ where: unresolvedShareWhere(start, end), _count: { _all: true }, _sum: { amount: true } }),
  ]);
  const names = await accountNames(db, payouts);
  const banks = await payeeBanks(db, payouts);
  const sum = (st?: string) => payouts.filter((p) => !st || p.status === st).reduce((a, p) => a + p.total, BigInt(0));
  return {
    month,
    period: { from: start.toISOString(), to: end.toISOString() },
    closing: closing ? serializeClosing(closing) : null,
    payouts: payouts.map((p) => serializePayout(p, names, banks)),
    totals: { all: moneyToApi(sum()), pending: moneyToApi(sum("PENDING")), paid: moneyToApi(sum("PAID")) },
    /** payable shares of this month not in any payout yet (month not closed, or payment recorded after closing → reopen) */
    notInPayout: { count: open._count._all, amount: moneyToApi(open._sum.amount ?? BigInt(0)) },
    /** shares without a payee account (cannot be paid until a contract override assigns one) */
    unresolvedShares: { count: unresolved._count._all, amount: moneyToApi(unresolved._sum.amount ?? BigInt(0)) },
  };
}
