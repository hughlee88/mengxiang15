/**
 * Settlement reports (HANDOFF 2.3 정산 조회: 건별 / 기간별 / 업체별).
 *  - ADMIN: per contract, summary by month / party type / account.
 *  - Own views (STORE / BROKER / INTERPRETER): only the shares paid to the caller's own account (store / office / user).
 *    Real-estate shares only — commerce (shop / travel / ads) lives in order_splits and is never read here, so a
 *    STORE response can never contain shop / travel figures. Allow-listed fields per role.
 *
 * Period: from / to = KST calendar dates (inclusive). A contract's basis date = the ad fee full-payment date (광고료 계약,
 * 2026-12-12) or the payment completion (legacy contracts); before that the contract date (ESTIMATED). Settlement month of
 * a share: see ad-fee.ts shareSettleMonth.
 */
import { z } from "zod";
import { moneyToApi } from "@/lib/money";
import { forbidden, notFound } from "../errors";
import { Prisma, type Db } from "../db";
import { AccountKind } from "../db/generated/enums";
import { ownPayeeAccount, type Actor } from "../rbac/ownership";
import { can } from "../rbac/permissions";
import { parsePeriod } from "../stores/stats";
import { serializeAdFeePayment, shareBasisAt, shareSettleMonth } from "./ad-fee";
import { accountNames, feeInclude, serializeFee } from "./contract-settlement";
import { shareStatus, type ShareStatus } from "./engine";
import { kstDateOf } from "./months";

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const zId = z.string().trim().min(1).max(40);

type Period = ReturnType<typeof parsePeriod>;
const dateOnly = (s: string) => new Date(`${s}T00:00:00.000Z`);
const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

export type DateField = "basis" | "contract" | "payment" | "receipt";

/**
 * live, ADMIN-confirmed contracts whose basis date lies in the period: ad-fee contracts — date the ad fee + VAT was fully
 * paid, else contract date; legacy contracts — payment completion, else contract date. "receipt": full-payment date only.
 */
function contractBasisWhere(p: Period, dateField: DateField): Prisma.ContractWhereInput {
  const pay = { gte: p.start, lt: p.end };
  const cdate = { gte: dateOnly(p.from), lte: dateOnly(p.to) };
  const sub: Prisma.ContractSubmissionWhereInput =
    dateField === "payment" ? { paymentCompletedAt: pay }
    : dateField === "contract" ? { contractDate: cdate }
    : dateField === "receipt" ? { adFeePaidInFullOn: cdate }
    : {
        OR: [
          { adFeeAmount: { not: null }, adFeePaidInFullOn: cdate },
          { adFeeAmount: { not: null }, adFeePaidInFullOn: null, contractDate: cdate },
          { adFeeAmount: null, paymentCompletedAt: pay },
          { adFeeAmount: null, paymentCompletedAt: null, contractDate: cdate },
        ],
      };
  return { currentForInquiryId: { not: null }, submission: { is: { status: "CONFIRMED", ...sub } } };
}

/** settlement month of the contract: AD_FEE basis for ad-fee contracts, payment month for legacy ones; null while not reached */
const settleMonthOf = (sub: { adFeeAmount: bigint | null; paymentCompletedAt: Date | null; adFeePaidInFullOn: Date | null } | null) =>
  sub ? shareSettleMonth(sub.adFeeAmount !== null ? "AD_FEE" : "TENANT", sub) : null;

// ───────────────────────────── ADMIN: per contract ─────────────────────────────

export const adminContractsQuery = z
  .object({ from: ymd.optional(), to: ymd.optional(), officeId: zId.optional(), storeId: zId.optional(), dateField: z.enum(["basis", "contract", "payment", "receipt"]).optional() })
  .strict();

const contractInclude = {
  fees: { include: feeInclude, orderBy: { side: "asc" } },
  submission: {
    select: {
      id: true, officeId: true, contractDate: true, paymentCompletedAt: true, feeCollectedFrom: true, brokerVatIncluded: true, listing: { select: { id: true, listingNo: true } },
      status: true, adFeeAmount: true, adFeePaidAmount: true, adFeePaidInFullOn: true, adFeeReceipts: { orderBy: [{ receivedOn: "asc" }, { recordedAt: "asc" }, { id: "asc" }] },
    },
  },
  inquiry: { select: { id: true, kind: true, storeId: true, interpreterId: true } },
  feeRuleVersion: { select: { version: true } },
} satisfies Prisma.ContractInclude;
type ContractRow = Prisma.ContractGetPayload<{ include: typeof contractInclude }>;

async function serializeContracts(db: Db, rows: ContractRow[]) {
  const names = await accountNames(db, [
    ...rows.flatMap((c) => c.fees.flatMap((f) => f.splits)),
    ...rows.map((c) => ({ accountKind: AccountKind.OFFICE, accountId: c.submission?.officeId ?? null })),
    ...rows.map((c) => ({ accountKind: AccountKind.STORE, accountId: c.inquiry.storeId })),
  ]);
  return rows.map((c) => {
    const sub = c.submission ?? null;
    const paid = sub?.paymentCompletedAt ?? null;
    const fees = c.fees.map((f) => serializeFee(f, sub, names));
    const ad = fees.find((f) => f.side === "AD_FEE") ?? null;
    const warnings: string[] = [];
    for (const f of fees) {
      // reference fees (ad-fee contracts) are never split: no RULES_MISSING / BRACKET_MISSING settlement warning
      if (f.status !== "OK" && !f.reference) warnings.push(`${f.status}:${f.side}`);
      if (f.splits.some((s) => s.status === "UNRESOLVED")) warnings.push(`PAYEE_UNRESOLVED:${f.side}`);
    }
    return {
      contractId: c.id,
      inquiryId: c.inquiryId,
      inquiryKind: c.inquiry.kind,
      listingId: c.submission?.listing.id ?? null,
      listingNo: c.submission?.listing.listingNo ?? null,
      officeId: c.submission?.officeId ?? null,
      officeName: c.submission ? (names.get(`${AccountKind.OFFICE}:${c.submission.officeId}`) ?? null) : null,
      storeId: c.inquiry.storeId,
      storeName: c.inquiry.storeId ? (names.get(`${AccountKind.STORE}:${c.inquiry.storeId}`) ?? null) : null,
      dealKind: c.dealKind,
      deposit: moneyToApi(c.deposit),
      monthlyRent: moneyToApi(c.monthlyRent),
      annualRent: moneyToApi(c.annualRent),
      salePrice: moneyToApi(c.contractAmount),
      contractDate: day(c.submission?.contractDate ?? null),
      paymentCompletedAt: paid?.toISOString() ?? null,
      settleMonth: settleMonthOf(sub),
      /** AD_FEE: 광고료 contract (2026-12-12); LEGACY: confirmed under the old brokerage-fee split */
      model: ad ? "AD_FEE" : "LEGACY",
      adFee: ad && sub ? { amount: ad.feeAmount, vat: ad.brokerVatAmount ?? 0, total: ad.feeAmount + (ad.brokerVatAmount ?? 0), payment: serializeAdFeePayment({ ...sub, contract: { fees: c.fees.filter((f) => f.side === "AD_FEE") } }) } : null,
      feeRuleVersion: c.feeRuleVersion.version,
      feeCollectedFrom: c.submission?.feeCollectedFrom ?? null,
      override: c.override ? { reason: c.overrideReason, by: c.overriddenBy, at: c.overriddenAt?.toISOString() ?? null, value: c.override } : null,
      fees,
      totals: {
        /** 중개보수 (reference for ad-fee contracts) — never includes the ad fee */
        fee: fees.filter((f) => f.side !== "AD_FEE").reduce((a, f) => a + (f.feeAmount ?? 0), 0),
        brokerVat: fees.filter((f) => f.side !== "AD_FEE").reduce((a, f) => a + (f.brokerVatAmount ?? 0), 0),
        adFee: ad?.feeAmount ?? 0,
      },
      warnings,
    };
  });
}

/** GET /api/admin/settlement/contracts?from&to&officeId&storeId&dateField — ADMIN (건별). */
export async function adminSettlementContracts(db: Db, actor: Actor, q: unknown, now = new Date()) {
  if (!can(actor.role, "settlement:manage")) throw forbidden();
  const b = adminContractsQuery.parse(q);
  const p = parsePeriod(b, now);
  const where: Prisma.ContractWhereInput = contractBasisWhere(p, b.dateField ?? "basis");
  if (b.officeId) where.submission = { is: { ...(where.submission as { is: Prisma.ContractSubmissionWhereInput }).is, officeId: b.officeId } };
  if (b.storeId) where.inquiry = { storeId: b.storeId };
  const rows = await db.contract.findMany({ where, include: contractInclude, orderBy: { createdAt: "desc" }, take: 1000 });
  return { period: { from: p.from, to: p.to }, dateField: b.dateField ?? "basis", items: await serializeContracts(db, rows) };
}

/** GET /api/admin/settlement/contracts/:id — ADMIN, one contract (any state incl. superseded / legacy). */
export async function adminSettlementContract(db: Db, actor: Actor, id: string) {
  if (!can(actor.role, "settlement:manage")) throw forbidden();
  const c = await db.contract.findUnique({ where: { id }, include: { ...contractInclude, overrideHistory: { orderBy: { at: "desc" } } } });
  if (!c) throw notFound();
  const [item] = await serializeContracts(db, [c]);
  return {
    ...item!,
    live: c.currentForInquiryId !== null,
    confirmed: !!c.feeInputs,
    feeInputs: c.feeInputs,
    overrideHistory: c.overrideHistory.map((h) => ({ id: h.id, before: h.before, after: h.after, reason: h.reason, changedBy: h.changedBy, at: h.at.toISOString() })),
  };
}

// ───────────────────────────── ADMIN: summary ─────────────────────────────

export const summaryQuery = z.object({ groupBy: z.enum(["month", "party", "account"]), from: ymd.optional(), to: ymd.optional() }).strict();

const STATUSES: ShareStatus[] = ["ESTIMATED", "PAYABLE", "IN_PAYOUT", "PAID", "RETAINED", "UNRESOLVED"];

/** GET /api/admin/settlement/summary?groupBy=month|party|account&from&to — ADMIN (기간별 / 업체별). */
export async function adminSettlementSummary(db: Db, actor: Actor, q: unknown, now = new Date()) {
  if (!can(actor.role, "settlement:manage")) throw forbidden();
  const b = summaryQuery.parse(q);
  const p = parsePeriod(b, now);
  const contractWhere = contractBasisWhere(p, "basis");
  const [shares, notOk] = await Promise.all([
    db.feeSplit.findMany({
      where: { fee: { contract: contractWhere } },
      include: {
        partyType: { select: { code: true, nameKo: true, resolver: true, sort: true } },
        payout: { select: { status: true } },
        fee: { select: { side: true, contract: { select: { submission: { select: { contractDate: true, paymentCompletedAt: true, adFeePaidInFullOn: true } } } } } },
      },
    }),
    db.brokerageFee.findMany({ where: { status: { not: "OK" }, reference: false, contract: contractWhere }, select: { status: true, feeAmount: true, contractId: true } }),
  ]);
  const names = b.groupBy === "account" ? await accountNames(db, shares) : new Map<string, string>();
  type Row = { key: string; label: string; partyTypeId?: string; accountKind?: string | null; accountId?: string | null; count: number; total: number } & Record<ShareStatus, number>;
  const rows = new Map<string, Row & { sort: number }>();
  // display: a rounding remainder row (원 단위 끝수) counts as part of its party's own share of the same fee, not as one more share
  const shareKey = (s: { feeId: string; partyTypeId: string; accountKind: string | null; accountId: string | null; note: string | null }) => `${s.feeId}|${s.partyTypeId}|${s.accountKind ?? ""}|${s.accountId ?? ""}|${s.note ?? ""}`;
  const hosts = new Set(shares.filter((s) => !s.isRemainder).map(shareKey));
  for (const s of shares) {
    const sub = s.fee.contract.submission;
    const basis = shareBasisAt(s.fee.side, sub);
    const status = shareStatus({ resolver: s.partyType.resolver, accountId: s.accountId, note: s.note, paymentCompletedAt: basis, payout: s.payout });
    let key: string;
    let label: string;
    let extra: Partial<Row> = {};
    if (b.groupBy === "month") {
      key = shareSettleMonth(s.fee.side, sub) ?? `${day(sub?.contractDate ?? null)?.slice(0, 7) ?? "-"}`;
      label = key;
    } else if (b.groupBy === "party") {
      key = s.partyTypeId;
      label = s.partyType.nameKo;
      extra = { partyTypeId: s.partyTypeId };
    } else {
      key = `${s.partyTypeId}|${s.accountKind ?? ""}|${s.accountId ?? ""}`;
      const n = s.accountKind && s.accountId ? names.get(`${s.accountKind}:${s.accountId}`) : null;
      label = `${s.partyType.nameKo} · ${n ?? (status === "RETAINED" ? "자체 귀속(지급 없음)" : "지급 계정 없음")}`;
      extra = { partyTypeId: s.partyTypeId, accountKind: s.accountKind, accountId: s.accountId };
    }
    const r = rows.get(key) ?? { key, label, ...extra, count: 0, total: 0, ESTIMATED: 0, PAYABLE: 0, IN_PAYOUT: 0, PAID: 0, RETAINED: 0, UNRESOLVED: 0, sort: s.partyType.sort };
    const amt = moneyToApi(s.amount);
    if (!(s.isRemainder && hosts.has(shareKey(s)))) r.count += 1;
    r.total += amt;
    r[status] += amt;
    rows.set(key, r);
  }
  const list = [...rows.values()].sort((a, c) => (b.groupBy === "month" ? a.key.localeCompare(c.key) : a.sort - c.sort || a.label.localeCompare(c.label)));
  const totals = Object.fromEntries(STATUSES.map((st) => [st, list.reduce((a, r) => a + r[st], 0)])) as Record<ShareStatus, number>;
  return {
    groupBy: b.groupBy,
    period: { from: p.from, to: p.to },
    rows: list.map(({ sort, ...r }) => (void sort, r)),
    totals: { ...totals, total: list.reduce((a, r) => a + r.total, 0), count: list.reduce((a, r) => a + r.count, 0) },
    /** fees that have no shares yet (RULES_MISSING / BRACKET_MISSING) — need an admin override */
    unsplitFees: {
      count: notOk.length,
      contracts: new Set(notOk.map((f) => f.contractId)).size,
      amount: notOk.reduce((a, f) => a + moneyToApi(f.feeAmount), 0),
      byStatus: { RULES_MISSING: notOk.filter((f) => f.status === "RULES_MISSING").length, BRACKET_MISSING: notOk.filter((f) => f.status === "BRACKET_MISSING").length },
    },
  };
}

// ───────────────────────────── own views (STORE / BROKER / INTERPRETER) ─────────────────────────────

export const ownQuery = z.object({ from: ymd.optional(), to: ymd.optional() }).strict();

export type OwnStatus = "ESTIMATED" | "PAYABLE" | "PAID";

/** Own shares + totals. Status: ESTIMATED (ad fee not fully paid / payment not completed) / PAYABLE (incl. in a pending payout) / PAID. */
export async function ownSettlement(db: Db, actor: Actor, q: unknown, now = new Date()) {
  if (!can(actor.role, "settlement:read_own")) throw forbidden();
  const acc = ownPayeeAccount(actor);
  if (!acc) throw forbidden();
  const p = parsePeriod(ownQuery.parse(q), now);
  const shares = await db.feeSplit.findMany({
    where: { accountKind: acc.accountKind, accountId: acc.accountId, fee: { contract: contractBasisWhere(p, "basis") } },
    include: {
      partyType: { select: { nameKo: true, resolver: true } },
      payout: { select: { month: true, status: true, dueDate: true, paidAt: true } },
      fee: {
        select: {
          side: true, transactionAmount: true, feeAmount: true, rateAppliedBp: true, contractId: true,
          contract: { select: { dealKind: true, inquiryId: true, submission: { select: { contractDate: true, paymentCompletedAt: true, adFeePaidInFullOn: true, listing: { select: { listingNo: true } } } } } },
        },
      },
    },
    orderBy: { fee: { contract: { createdAt: "desc" } } },
  });
  const items = shares.map((s) => {
    const sub = s.fee.contract.submission;
    const paid = sub?.paymentCompletedAt ?? null;
    const full = shareStatus({ resolver: s.partyType.resolver, accountId: s.accountId, note: s.note, paymentCompletedAt: shareBasisAt(s.fee.side, sub), payout: s.payout });
    const status: OwnStatus = full === "PAID" ? "PAID" : full === "IN_PAYOUT" || full === "PAYABLE" ? "PAYABLE" : "ESTIMATED";
    // allow-list (common to every own view)
    const base = {
      id: s.id,
      listingNo: sub?.listing.listingNo ?? null,
      dealKind: s.fee.contract.dealKind,
      payerSide: s.fee.side,
      contractDate: day(sub?.contractDate ?? null),
      paymentCompletedAt: paid?.toISOString() ?? null,
      /** date the ad fee + VAT was fully paid (AD_FEE shares) — the settlement basis since 2026-12-12 (null: not fully paid yet) */
      adFeeReceivedOn: s.fee.side === "AD_FEE" && sub?.adFeePaidInFullOn ? day(sub.adFeePaidInFullOn) : null,
      settleMonth: shareSettleMonth(s.fee.side, sub),
      ratioBp: s.ratioBp,
      amount: moneyToApi(s.amount),
      status,
      payout: s.payout ? { month: s.payout.month, status: s.payout.status, dueDate: s.payout.dueDate.toISOString().slice(0, 10), paidAt: s.payout.paidAt?.toISOString() ?? null } : null,
    };
    if (acc.view.feeDetail)
      return { ...base, inquiryId: s.fee.contract.inquiryId, contractId: s.fee.contractId, transactionAmount: moneyToApi(s.fee.transactionAmount), feeAmount: moneyToApi(s.fee.feeAmount), rateAppliedBp: s.fee.rateAppliedBp };
    if (acc.view.inquiryId) return { ...base, inquiryId: s.fee.contract.inquiryId };
    return base;
  });
  const sum = (st: OwnStatus) => items.filter((i) => i.status === st).reduce((a, i) => a + i.amount, 0);
  return {
    period: { from: p.from, to: p.to },
    accountKind: acc.accountKind,
    items,
    totals: { estimated: sum("ESTIMATED"), payable: sum("PAYABLE"), paid: sum("PAID"), count: items.length },
    note: `금액은 원 단위 정수입니다. 기준일: 광고료 전액 입금이 확인된 날(정산 월), 그 전 건은 계약일. 이전 방식 계약은 대금 집행 완료일. 조회 기준 ${kstDateOf(now)}.`,
  };
}
