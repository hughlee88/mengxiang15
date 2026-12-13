/**
 * 부동산 광고료 (owner decision 2026-12-12, HANDOFF 3.6 A). The broker settles the brokerage fee with the customer
 * himself (the app's fee is only a reference) and pays the platform an advertising fee (광고료, VAT on top). The ad fee
 * EXCLUDING VAT is split: QR store / interpreter by the versioned setting `realestate.adFee.splitBp` (initial 8% / 12%),
 * the platform (remainder party of the fee rule version) keeps the rest incl. rounding and every share without a payee
 * (no attributed QR store / no assigned interpreter → UNRESOLVED_TO_PLATFORM). No broker share.
 *
 * Storage: one brokerage_fees row with side AD_FEE per ad-fee contract (feeAmount = ad fee, brokerVatAmount = its VAT)
 * whose fee_splits are the shares — so the monthly closing / payouts / reports / DB guards work unchanged. The per-side
 * brokerage fees stay as `reference` rows without splits. The split values in force at confirmation are frozen in
 * contracts.fee_inputs.adFee (immutable).
 *
 * Payments (owner decision 2026-12-12, partial payments): ADMIN records each payment the office makes as one row of
 * ad_fee_receipts (KST date, amount > 0, method, reference). Σ amounts never exceeds the total due = ad fee + VAT (VAT
 * frozen at confirm) — service + DB trigger. Payment status: 입금 대기 (0) / 일부 입금 / 입금 완료 (Σ = total). DB triggers
 * keep contract_submissions.ad_fee_paid_amount and ad_fee_paid_in_full_on (= date of the receipt that completed the
 * total, i.e. the latest receipt date once fully paid). AD_FEE shares are payable only once fully paid; settlement month
 * = month of ad_fee_paid_in_full_on. Any single receipt may be deleted (undo, with a reason, audited) while no AD_FEE
 * share of the contract is in a payout (service + DB trigger). Legacy contracts (no ad fee) keep their splits and the
 * payment-completion basis. The single-receipt columns (ad_fee_received_*) are legacy and no longer used.
 */
import { z } from "zod";
import { BP_SCALE, BP_SCALE_BIG, moneyToApi } from "@/lib/money";
import { writeAudit } from "../audit";
import { ApiError, forbidden, notFound } from "../errors";
import { Prisma, type Db, type Tx } from "../db";
import { withSerializationRetry } from "../db/retry";
import { AccountKind, FeeSide, type PartyResolver, type RoundingMode } from "../db/generated/enums";
import type { Actor } from "../rbac/ownership";
import { ownPayeeAccount } from "../rbac/ownership";
import { can } from "../rbac/permissions";
import { getSetting, getSettingRow } from "../settings";
import { accountNames } from "./contract-settlement";
import { splitFee, type FeeShare, type PayeeAccount } from "./engine";
import { getFeeRuleVersionAt } from "./fee-rules";
import { csvDocument } from "../csv";
import { assertMonth, kstMonthOf, kstMonthRange } from "./months";
import { applyRounding, type RoundingRule } from "./rounding";
import { mergeRoundingRows, samePartyAndPayee } from "./display";

type DbLike = Db | Tx;
const B = (n: number | bigint | string) => BigInt(n);
const ZERO = B(0);

export interface AdFeeRow {
  partyTypeId: string;
  code: string;
  nameKo: string;
  resolver: PartyResolver;
  ratioBp: number;
}

/** contracts.fee_inputs.adFee — frozen at confirmation (amounts as decimal strings) */
export interface AdFeeInputs {
  /** ad fee EXCLUDING VAT (원) — the split base */
  amount: string;
  /** settings tax.vat.bp at confirmation */
  vatBp: number;
  vatAmount: string;
  /** setting realestate.adFee.splitBp in force at confirmation + when that version started */
  splitBp: Record<string, number>;
  splitSettingFrom: string;
  /** split rows incl. the platform row (10000 − Σ) */
  rows: AdFeeRow[];
  remainderPartyTypeId: string;
  rounding: { mode: RoundingMode; unit: number };
}

/** VAT on top of the ad fee (rounding of the fee rule version, integer won) */
export function adFeeVat(amount: bigint, vatBp: number, rounding: RoundingRule): bigint {
  return applyRounding(amount * B(vatBp), rounding, BP_SCALE_BIG);
}

/**
 * Split rows from the setting (keys = party type codes: QR store, interpreter) + the remainder party with 10000 − Σ (pure).
 * Throws 500 AD_FEE_PARTY_MISSING when a party type code of the setting does not exist / is inactive.
 */
export function adFeeRowsOf(
  splitBp: Record<string, number>,
  parties: readonly { id: string; code: string; nameKo: string; resolver: PartyResolver; active: boolean }[],
  remainderPartyTypeId: string,
): AdFeeRow[] {
  const rows: AdFeeRow[] = [];
  for (const [code, ratioBp] of Object.entries(splitBp)) {
    const p = parties.find((x) => x.code === code && x.active);
    if (!p) throw new ApiError(500, "AD_FEE_PARTY_MISSING", `광고료 배분에 필요한 당사자 유형(${code})이 없습니다. 설정의 당사자 유형을 확인하세요.`, { code });
    rows.push({ partyTypeId: p.id, code: p.code, nameKo: p.nameKo, resolver: p.resolver, ratioBp });
  }
  const rem = parties.find((x) => x.id === remainderPartyTypeId);
  if (!rem) throw new ApiError(500, "AD_FEE_PARTY_MISSING", "광고료 나머지를 받을 당사자 유형(수수료 규칙의 나머지 귀속 당사자)이 없습니다.");
  const used = rows.reduce((a, r) => a + r.ratioBp, 0);
  if (used > BP_SCALE) throw new ApiError(500, "AD_FEE_SPLIT_INVALID", "광고료 배분 비율의 합이 100%를 넘습니다.");
  rows.push({ partyTypeId: rem.id, code: rem.code, nameKo: rem.nameKo, resolver: rem.resolver, ratioBp: BP_SCALE - used });
  return rows;
}

/** Frozen ad-fee inputs for a confirmation at `at` (settings in force then). */
export async function buildAdFeeInputs(
  db: DbLike, amount: bigint, version: { remainderPartyTypeId: string; roundingMode: RoundingMode; roundingUnit: number }, at = new Date(),
): Promise<AdFeeInputs> {
  if (amount <= ZERO) throw new ApiError(400, "AD_FEE_REQUIRED", "광고료(부가세 별도)를 1원 이상 입력하세요.");
  const row = await getSettingRow(db, "realestate.adFee.splitBp", at);
  if (!row) throw new ApiError(500, "SETTING_MISSING", "설정값이 없습니다: realestate.adFee.splitBp");
  const splitBp = await getSetting(db, "realestate.adFee.splitBp", at);
  const vatBp = await getSetting(db, "tax.vat.bp", at);
  const parties = await db.partyType.findMany({ where: { OR: [{ code: { in: Object.keys(splitBp) } }, { id: version.remainderPartyTypeId }] } });
  const rounding = { mode: version.roundingMode, unit: version.roundingUnit };
  return {
    amount: amount.toString(), vatBp, vatAmount: adFeeVat(amount, vatBp, rounding).toString(), splitBp, splitSettingFrom: row.effectiveFrom.toISOString(),
    rows: adFeeRowsOf(splitBp, parties, version.remainderPartyTypeId), remainderPartyTypeId: version.remainderPartyTypeId, rounding,
  };
}

/**
 * The ad fee split (pure): rows in bp of `amount` (VAT excluded), remainder + shares without a payee → remainder party
 * (note UNRESOLVED_TO_PLATFORM). Σ = amount exactly.
 */
export function splitAdFee(
  amount: bigint, rows: readonly { partyTypeId: string; ratioBp: number; resolver?: string; accountKind?: AccountKind | null; accountId?: string | null }[],
  rounding: RoundingRule, remainderPartyTypeId: string, payeeOf: (partyTypeId: string) => PayeeAccount, resolverOf: (partyTypeId: string) => string | undefined,
): FeeShare[] {
  return splitFee(amount, rows, rounding, remainderPartyTypeId, payeeOf, { unresolvedShareTo: "REMAINDER_PARTY", resolverOf });
}

/** Korean explanation lines of an ad fee */
export function adFeeLines(x: { amount: bigint; vatBp: number; vatAmount: bigint; rows: readonly { nameKo: string; ratioBp: number }[]; remainderName: string; splitSettingFrom?: string | null; manual?: boolean }): string[] {
  const won = (v: bigint) => `${v.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")}원`;
  const pct = (bp: number) => `${bp / 100}%`;
  const lines = [
    `광고료 (부가세 별도): ${won(x.amount)}${x.manual ? " — 운영자 예외로 정정한 금액" : ""}`,
    `부가세 ${pct(x.vatBp)}: ${won(x.vatAmount)} · 사무소가 내는 합계 ${won(x.amount + x.vatAmount)}`,
    `배분 기준: 부가세를 뺀 광고료 ${won(x.amount)} — ${x.rows.map((r) => `${r.nameKo} ${pct(r.ratioBp)}`).join(" / ")}`,
    `받을 계정이 없는 몫과 원 단위 끝수는 ${x.remainderName}에 귀속됩니다`,
  ];
  if (x.splitSettingFrom) lines.push(`배분 비율: 계약 확인 시점 설정 (${x.splitSettingFrom.slice(0, 10)}부터 적용된 값)`);
  return lines;
}

// ───────────────────────────── settlement basis ─────────────────────────────

const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** settlement basis facts of a submission: ad fee fully paid on (KST date) / payment completion (legacy) */
export type BasisFacts = { paymentCompletedAt: Date | null; adFeePaidInFullOn?: Date | null };

/** Settlement basis of a share: ad fee fully paid on (AD_FEE) / payment completion (legacy). null = not yet. */
export function shareBasisAt(side: FeeSide | string, sub: BasisFacts | null | undefined): Date | null {
  if (!sub) return null;
  return side === FeeSide.AD_FEE ? (sub.adFeePaidInFullOn ?? null) : sub.paymentCompletedAt;
}

/** Settlement month (YYYY-MM) of a share; null while not payable. AD_FEE: month of the full-payment date (already a KST date). */
export function shareSettleMonth(side: FeeSide | string, sub: BasisFacts | null | undefined): string | null {
  if (!sub) return null;
  if (side === FeeSide.AD_FEE) return sub.adFeePaidInFullOn ? ymd(sub.adFeePaidInFullOn).slice(0, 7) : null;
  return sub.paymentCompletedAt ? kstMonthOf(sub.paymentCompletedAt) : null;
}

/** [start, end) instants of a KST period → [start, end) of the KST calendar dates (UTC-midnight Date values of @db.Date). */
export function kstDateRange(start: Date, end: Date): { gte: Date; lt: Date } {
  const H9 = 9 * 3_600_000;
  return { gte: new Date(start.getTime() + H9), lt: new Date(end.getTime() + H9) };
}

// ───────────────────────────── payments (ADMIN) ─────────────────────────────

const zYmd = z.iso.date();
const zWonPos = z.union([z.number(), z.string()]).transform((v, ctx) => {
  const s = String(v).trim();
  if (!/^\d{1,15}$/.test(s) || B(s) <= ZERO) {
    ctx.addIssue({ code: "custom", message: "금액은 1원 이상의 정수로 입력하세요." });
    return z.NEVER;
  }
  return B(s);
});
export const adFeeReceiptSchema = z
  .object({ receivedOn: zYmd, amount: zWonPos, method: z.enum(["TRANSFER", "CASH", "OTHER"]), reference: z.string().trim().max(200).optional() })
  .strict();
export const adFeeReceiptUndoSchema = z
  .object({ receiptId: z.string().trim().min(1).max(60), reason: z.string().trim().min(1, "취소 사유를 입력하세요.").max(300) })
  .strict();

const kstYmd = (now: Date) => new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);

async function lockSubmission(tx: Tx, inquiryId: string) {
  const s = await tx.contractSubmission.findUnique({ where: { inquiryId }, select: { id: true } });
  if (!s) throw notFound("제출된 계약 내용이 없습니다.");
  await tx.$queryRaw`SELECT "id" FROM "contract_submissions" WHERE "id" = ${s.id} FOR UPDATE`;
  return tx.contractSubmission.findUniqueOrThrow({ where: { id: s.id } });
}

/** The AD_FEE row of a contract (null for legacy contracts) */
async function adFeeRow(db: DbLike, contractId: string | null) {
  if (!contractId) return null;
  return db.brokerageFee.findUnique({ where: { contractId_side: { contractId, side: FeeSide.AD_FEE } }, select: { id: true, feeAmount: true, brokerVatAmount: true } });
}

/** amount the office owes: ad fee + VAT (from the confirmed AD_FEE row) */
export const adFeeDue = (f: { feeAmount: bigint; brokerVatAmount: bigint | null }) => f.feeAmount + (f.brokerVatAmount ?? ZERO);

/** 입금 대기 / 일부 입금 / 입금 완료 */
export type AdFeePaymentStatus = "AWAITING" | "PARTIAL" | "PAID";
export const adFeePaymentStatus = (paid: bigint, total: bigint): AdFeePaymentStatus => (paid <= ZERO ? "AWAITING" : paid >= total ? "PAID" : "PARTIAL");

/** prisma include for serializeAdFeePayment: the receipts + the confirmed AD_FEE row (ad fee + VAT) */
export const adFeePaymentInclude = {
  adFeeReceipts: { orderBy: [{ receivedOn: "asc" }, { recordedAt: "asc" }, { id: "asc" }] },
  contract: { select: { fees: { where: { side: FeeSide.AD_FEE }, select: { feeAmount: true, brokerVatAmount: true } } } },
} satisfies Prisma.ContractSubmissionInclude;

type ReceiptRow = { id: string; receivedOn: Date; amount: bigint; method: string; reference: string | null; recordedBy: string; recordedAt: Date };
export type PaymentSource = {
  status: string; adFeeAmount: bigint | null; adFeePaidAmount: bigint; adFeePaidInFullOn: Date | null;
  adFeeReceipts?: ReceiptRow[]; contract?: { fees: { feeAmount: bigint; brokerVatAmount: bigint | null }[] } | null;
};

export const serializeReceipt = (r: ReceiptRow) => ({
  id: r.id, receivedOn: ymd(r.receivedOn), amount: moneyToApi(r.amount), method: r.method, reference: r.reference, recordedBy: r.recordedBy, recordedAt: r.recordedAt.toISOString(),
});

/**
 * Payment state of a CONFIRMED ad-fee submission (null otherwise): total due (ad fee + VAT), paid so far, remaining,
 * status, full-payment date + settlement month, and the receipts (when loaded with adFeePaymentInclude).
 */
export function serializeAdFeePayment(s: PaymentSource) {
  const fee = s.contract?.fees[0];
  if (s.status !== "CONFIRMED" || s.adFeeAmount === null || !fee) return null;
  const total = adFeeDue(fee);
  const paid = s.adFeePaidAmount;
  return {
    status: adFeePaymentStatus(paid, total),
    total: moneyToApi(total), paid: moneyToApi(paid), remaining: moneyToApi(total - paid),
    /** date of the receipt that completed the total (KST) — null while not fully paid */
    paidInFullOn: s.adFeePaidInFullOn ? ymd(s.adFeePaidInFullOn) : null,
    /** settlement month of the QR store / interpreter shares = month of paidInFullOn */
    settleMonth: s.adFeePaidInFullOn ? ymd(s.adFeePaidInFullOn).slice(0, 7) : null,
    receipts: (s.adFeeReceipts ?? []).map(serializeReceipt),
  };
}

/** re-read the payment state of a submission (after a change) */
async function paymentOf(db: DbLike, submissionId: string) {
  return serializeAdFeePayment(await db.contractSubmission.findUniqueOrThrow({ where: { id: submissionId }, include: adFeePaymentInclude }));
}

/**
 * POST /api/inquiries/:id/contract-submission/ad-fee-receipt {receivedOn, amount, method, reference?} — ADMIN
 * ("settlement:manage"). One (partial) payment: amount > 0, date not in the future, Σ ≤ ad fee + VAT (400
 * AMOUNT_EXCEEDS_REMAINING). Returns the payment state + `completed` (this receipt completed the total) and warnings
 * MONTH_ALREADY_CLOSED:<month> when the completing receipt's month is already closed (shares wait for a reopen).
 */
export async function recordAdFeeReceipt(db: Db, actor: Actor, inquiryId: string, body: unknown, ip?: string, now = new Date()) {
  if (!can(actor.role, "settlement:manage")) throw forbidden();
  const p = adFeeReceiptSchema.parse(body);
  if (p.receivedOn > kstYmd(now)) throw new ApiError(400, "RECEIVED_DATE_IN_FUTURE", "입금일은 오늘(한국 시간) 이후일 수 없습니다.");
  const warnings: string[] = [];
  let completed = false;
  const submissionId = await withSerializationRetry(() => db.$transaction(async (tx) => {
    warnings.length = 0;
    completed = false;
    const s = await lockSubmission(tx, inquiryId);
    if (s.status !== "CONFIRMED" || !s.contractId) throw new ApiError(409, "SUBMISSION_NOT_CONFIRMED", "운영자가 확인한 계약에만 광고료 입금을 기록합니다.");
    if (s.adFeeAmount === null) throw new ApiError(409, "NOT_AD_FEE_CONTRACT", "광고료가 없는 이전 방식 계약입니다.");
    const fee = await adFeeRow(tx, s.contractId);
    if (!fee) throw new ApiError(409, "NOT_AD_FEE_CONTRACT", "광고료 정산 내역이 없는 계약입니다.");
    const due = adFeeDue(fee);
    const remaining = due - s.adFeePaidAmount;
    if (remaining <= ZERO) throw new ApiError(409, "ALREADY_PAID_IN_FULL", "이미 광고료 전액 입금이 기록되어 있습니다.", { due: moneyToApi(due) });
    if (p.amount > remaining)
      throw new ApiError(400, "AMOUNT_EXCEEDS_REMAINING", "입금액이 남은 금액보다 많습니다. 받은 금액을 다시 확인하세요.", { due: moneyToApi(due), paid: moneyToApi(s.adFeePaidAmount), remaining: moneyToApi(remaining) });
    const r = await tx.adFeeReceipt.create({
      data: { submissionId: s.id, receivedOn: new Date(`${p.receivedOn}T00:00:00.000Z`), amount: p.amount, method: p.method, reference: p.reference || null, recordedBy: actor.id, recordedAt: now },
    });
    // the DB trigger has derived the payment state
    const after = await tx.contractSubmission.findUniqueOrThrow({ where: { id: s.id }, select: { adFeePaidAmount: true, adFeePaidInFullOn: true } });
    if (after.adFeePaidInFullOn) {
      completed = true;
      const month = ymd(after.adFeePaidInFullOn).slice(0, 7);
      if (await tx.settlementClosing.findUnique({ where: { month }, select: { id: true } })) warnings.push(`MONTH_ALREADY_CLOSED:${month}`);
    }
    await writeAudit(tx, {
      actor, action: "contract.adFee.received", targetType: "contract_submission", targetId: s.id,
      after: {
        receiptId: r.id, receivedOn: p.receivedOn, amount: p.amount, method: p.method, reference: p.reference ?? null, due,
        paidBefore: s.adFeePaidAmount, paidAfter: after.adFeePaidAmount, paidInFullOn: after.adFeePaidInFullOn ? ymd(after.adFeePaidInFullOn) : null,
      },
      ip,
    });
    return s.id;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }));
  return { payment: await paymentOf(db, submissionId), completed, warnings };
}

/**
 * POST …/ad-fee-receipt/undo {receiptId, reason} — ADMIN: deletes one wrong receipt record (audited with the reason);
 * 409 PAYOUT_LOCKED once an ad-fee share of the contract is in a payout (also a DB trigger).
 */
export async function undoAdFeeReceipt(db: Db, actor: Actor, inquiryId: string, body: unknown, ip?: string) {
  if (!can(actor.role, "settlement:manage")) throw forbidden();
  const p = adFeeReceiptUndoSchema.parse(body);
  const submissionId = await withSerializationRetry(() => db.$transaction(async (tx) => {
    const s = await lockSubmission(tx, inquiryId);
    const r = await tx.adFeeReceipt.findUnique({ where: { id: p.receiptId } });
    if (!r || r.submissionId !== s.id) throw new ApiError(404, "RECEIPT_NOT_FOUND", "이 계약의 입금 기록이 아닙니다.");
    if (s.contractId) {
      await tx.$queryRaw`SELECT fs."id" FROM "fee_splits" fs JOIN "brokerage_fees" bf ON bf."id" = fs."fee_id" WHERE bf."contract_id" = ${s.contractId} ORDER BY fs."id" FOR UPDATE OF fs`;
      const locked = await tx.feeSplit.count({ where: { payoutId: { not: null }, fee: { contractId: s.contractId, side: FeeSide.AD_FEE } } });
      if (locked > 0) throw new ApiError(409, "PAYOUT_LOCKED", "이미 지급(월 결산)에 포함된 광고료라 입금 기록을 취소할 수 없습니다.", { paidShares: locked });
    }
    await tx.adFeeReceipt.delete({ where: { id: r.id } });
    await writeAudit(tx, {
      actor, action: "contract.adFee.receiptUndone", targetType: "contract_submission", targetId: s.id,
      before: { ...serializeReceipt(r), paidBefore: s.adFeePaidAmount, paidInFullOnBefore: s.adFeePaidInFullOn ? ymd(s.adFeePaidInFullOn) : null }, after: { reason: p.reason }, ip,
    });
    return s.id;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }));
  return { payment: await paymentOf(db, submissionId) };
}

// ───────────────────────────── lists ─────────────────────────────

/**
 * stores/stats → settlement/reports → contract-settlement → this module: a static import of stores/stats here would close
 * that cycle and leave reports' `feeInclude` undefined at load time, so the period parser is loaded on first use.
 */
const periodParser = async () => (await import("../stores/stats")).parsePeriod;

export const adminAdFeeQuery = z
  .object({ status: z.enum(["unpaid", "awaiting", "partial", "received"]).optional(), from: z.iso.date().optional(), to: z.iso.date().optional() })
  .strict();

const adminInclude = {
  listing: { select: { listingNo: true } },
  adFeeReceipts: adFeePaymentInclude.adFeeReceipts,
  contract: {
    select: {
      id: true, currentForInquiryId: true,
      fees: {
        where: { side: FeeSide.AD_FEE },
        select: {
          feeAmount: true, brokerVatAmount: true,
          splits: { select: { amount: true, accountKind: true, accountId: true, note: true, isRemainder: true, ratioBp: true, payoutId: true, partyType: { select: { code: true, nameKo: true } } }, orderBy: [{ isRemainder: "asc" }, { partyType: { sort: "asc" } }] },
        },
      },
    },
  },
} satisfies Prisma.ContractSubmissionInclude;

/** confirmed, live ad-fee contracts */
const liveAdFeeWhere: Prisma.ContractSubmissionWhereInput = { status: "CONFIRMED", adFeeAmount: { not: null }, contract: { is: { currentForInquiryId: { not: null } } } };

/**
 * GET /api/admin/settlement/ad-fees?status=unpaid|awaiting|partial|received&from&to — ADMIN. unpaid (default, 미수):
 * awaiting + partial; awaiting: every confirmed live ad-fee contract without any payment; partial: paid in part (no
 * period); received: fully paid with the full-payment date in the KST period. Items carry paid so far / remaining and
 * the receipts; `counts` = number of contracts per tab (received: in the period).
 */
export async function listAdFees(db: Db, actor: Actor, q: unknown, now = new Date()) {
  if (!can(actor.role, "settlement:manage")) throw forbidden();
  const b = adminAdFeeQuery.parse(q);
  const status = b.status ?? "unpaid";
  const p = (await periodParser())(b, now);
  const whereOf: Record<typeof status, Prisma.ContractSubmissionWhereInput> = {
    unpaid: { ...liveAdFeeWhere, adFeePaidInFullOn: null },
    awaiting: { ...liveAdFeeWhere, adFeePaidAmount: 0 },
    partial: { ...liveAdFeeWhere, adFeePaidAmount: { gt: 0 }, adFeePaidInFullOn: null },
    received: { ...liveAdFeeWhere, adFeePaidInFullOn: { gte: new Date(`${p.from}T00:00:00.000Z`), lte: new Date(`${p.to}T00:00:00.000Z`) } },
  };
  const rows = await db.contractSubmission.findMany({ where: whereOf[status], include: adminInclude, orderBy: status === "received" ? { adFeePaidInFullOn: "desc" } : { reviewedAt: "asc" }, take: 500 });
  const counts = {
    awaiting: await db.contractSubmission.count({ where: whereOf.awaiting }),
    partial: await db.contractSubmission.count({ where: whereOf.partial }),
    received: await db.contractSubmission.count({ where: whereOf.received }),
  };
  const names = await accountNames(db, [
    ...rows.flatMap((r) => r.contract?.fees.flatMap((f) => f.splits) ?? []),
    ...rows.map((r) => ({ accountKind: AccountKind.OFFICE, accountId: r.officeId })),
  ]);
  const items = rows.map((r) => {
    const fee = r.contract?.fees[0] ?? null;
    const amount = fee?.feeAmount ?? r.adFeeAmount ?? ZERO;
    const vat = fee?.brokerVatAmount ?? ZERO;
    const pay = serializeAdFeePayment(r);
    return {
      inquiryId: r.inquiryId, submissionId: r.id, contractId: r.contractId, listingNo: r.listing.listingNo, officeId: r.officeId,
      officeName: names.get(`${AccountKind.OFFICE}:${r.officeId}`) ?? null, contractDate: ymd(r.contractDate), confirmedAt: r.reviewedAt?.toISOString() ?? null,
      adFee: moneyToApi(amount), vat: moneyToApi(vat), total: moneyToApi(amount + vat),
      payment: pay,
      paid: pay?.paid ?? 0, remaining: pay?.remaining ?? moneyToApi(amount + vat),
      inPayout: !!fee?.splits.some((s) => s.payoutId),
      /** display: the rounding remainder row is folded into its party's row (roundingAmount; stored splits unchanged) */
      shares: mergeRoundingRows(
        (fee?.splits ?? []).map((s) => ({
          partyCode: s.partyType.code, partyName: s.partyType.nameKo, ratioBp: s.ratioBp, amount: moneyToApi(s.amount), isRemainder: s.isRemainder, note: s.note,
          accountKind: s.accountKind, accountId: s.accountId,
          accountName: s.accountKind && s.accountId ? (names.get(`${s.accountKind}:${s.accountId}`) ?? null) : null,
        })),
        samePartyAndPayee,
      ),
    };
  });
  const sum = (f: (i: (typeof items)[number]) => number) => items.reduce((a, i) => a + f(i), 0);
  return {
    status,
    period: status === "received" ? { from: p.from, to: p.to } : null,
    counts: { unpaid: counts.awaiting + counts.partial, ...counts },
    items,
    totals: { count: items.length, adFee: sum((i) => i.adFee), vat: sum((i) => i.vat), total: sum((i) => i.total), paid: sum((i) => i.paid), remaining: sum((i) => i.remaining) },
  };
}

export type BrokerAdFeeStatus = "REVIEW" | "REJECTED" | AdFeePaymentStatus;

/**
 * GET /api/broker/settlement — BROKER: the office's ad fees (광고료) per contract submission: 물건 번호, 계약일, 광고료, 부가세,
 * 합계, 입금액, 남은 금액, 상태 (확인 대기 / 반려 / 입금 대기 / 일부 입금 / 입금 완료). Basis date in the period: the full-payment
 * date when fully paid, else 계약일. Never shows the QR store / interpreter shares or other offices. Unconfirmed
 * submissions show the VAT at today's rate.
 */
export async function brokerAdFees(db: Db, actor: Actor, q: { from?: string; to?: string }, now = new Date()) {
  if (!can(actor.role, "settlement:read_own")) throw forbidden();
  const acc = ownPayeeAccount(actor);
  if (!acc || acc.accountKind !== "OFFICE") throw forbidden();
  const p = (await periodParser())(q, now);
  const dfrom = new Date(`${p.from}T00:00:00.000Z`);
  const dto = new Date(`${p.to}T00:00:00.000Z`);
  const rows = await db.contractSubmission.findMany({
    where: {
      officeId: acc.accountId, adFeeAmount: { not: null },
      OR: [{ adFeePaidInFullOn: { gte: dfrom, lte: dto } }, { adFeePaidInFullOn: null, contractDate: { gte: dfrom, lte: dto } }],
    },
    select: {
      id: true, inquiryId: true, status: true, contractDate: true, adFeeAmount: true, adFeePaidAmount: true, adFeePaidInFullOn: true,
      listing: { select: { listingNo: true } },
      contract: { select: { fees: { where: { side: FeeSide.AD_FEE }, select: { feeAmount: true, brokerVatAmount: true } } } },
    },
    orderBy: [{ contractDate: "desc" }, { id: "asc" }],
    take: 1000,
  });
  // VAT of not-yet-confirmed submissions: today's rate and rounding (the confirmed row freezes its own)
  const vatBp = await getSetting(db, "tax.vat.bp", now);
  const v = await getFeeRuleVersionAt(db, now);
  const rounding = { mode: v?.roundingMode ?? "FLOOR", unit: v?.roundingUnit ?? 1 } as RoundingRule;
  const items = rows.map((r) => {
    const fee = r.status === "CONFIRMED" ? (r.contract?.fees[0] ?? null) : null;
    const amount = fee?.feeAmount ?? r.adFeeAmount!;
    const vat = fee ? (fee.brokerVatAmount ?? ZERO) : adFeeVat(r.adFeeAmount!, vatBp, rounding);
    const paid = fee ? r.adFeePaidAmount : ZERO;
    const status: BrokerAdFeeStatus = r.status === "SUBMITTED" ? "REVIEW" : r.status === "REJECTED" ? "REJECTED" : adFeePaymentStatus(paid, amount + vat);
    return {
      inquiryId: r.inquiryId, listingNo: r.listing.listingNo, contractDate: ymd(r.contractDate),
      adFee: moneyToApi(amount), vat: moneyToApi(vat), total: moneyToApi(amount + vat),
      /** received so far / still to send (0 before confirmation: nothing to send yet) */
      paid: moneyToApi(paid), remaining: fee ? moneyToApi(amount + vat - paid) : 0,
      status, paidInFullOn: r.adFeePaidInFullOn ? ymd(r.adFeePaidInFullOn) : null,
      /** VAT not yet fixed (submission not confirmed) */
      estimated: !fee,
    };
  });
  const sum = (f: (i: (typeof items)[number]) => boolean, g: (i: (typeof items)[number]) => number = (i) => i.total) => items.filter(f).reduce((a, i) => a + g(i), 0);
  return {
    period: { from: p.from, to: p.to },
    items,
    totals: {
      count: items.length,
      adFee: sum(() => true, (i) => i.adFee),
      vat: sum(() => true, (i) => i.vat),
      total: sum(() => true),
      review: sum((i) => i.status === "REVIEW"),
      /** still to send: remaining of 입금 대기 + 일부 입금 */
      remaining: sum((i) => i.status === "AWAITING" || i.status === "PARTIAL", (i) => i.remaining),
      /** received so far (incl. partial payments) */
      paid: sum(() => true, (i) => i.paid),
      partialCount: items.filter((i) => i.status === "PARTIAL").length,
    },
    note: "광고료는 부가세 별도이며, 운영자가 계약을 확인한 뒤 합계(광고료 + 부가세)를 운영자가 알려 준 계좌로 보내 주세요(송금할 때 통장 표시에 물건 번호). 나눠서 보내도 됩니다. 기준일: 전액 입금이 확인된 날, 그 전에는 계약일.",
  };
}

// ───────────────────────────── monthly totals for tax invoices ─────────────────────────────

export const monthlyAdFeeQuery = z.object({ from: z.string().optional(), to: z.string().optional(), format: z.enum(["json", "csv", "csv-detail"]).optional() }).strict();

/** 과세 유형 (office, staff only) */
export const VAT_TYPE_KO: Record<string, string> = { GENERAL: "일반과세자", SIMPLIFIED: "간이과세자" };

/**
 * GET /api/admin/settlement/ad-fees/monthly?from=YYYY-MM&to=YYYY-MM[&format=csv] — ADMIN: 월별 광고료 합계 (세금계산서용).
 * One row per office per month; basis month = KST month the ad-fee contract was confirmed by ADMIN (reviewedAt). Live
 * confirmed ad-fee contracts only. Columns: contracts, ad fee (공급가액), VAT, total, received so far (any date), unpaid.
 * Default: the current KST month; at most 24 months.
 */
export async function monthlyAdFeeSummary(db: Db, actor: Actor, q: unknown, now = new Date()) {
  if (!can(actor.role, "settlement:manage")) throw forbidden();
  const b = monthlyAdFeeQuery.parse(q);
  const cur = kstMonthOf(now);
  const from = assertMonth(b.from ?? b.to ?? cur);
  const to = assertMonth(b.to ?? from);
  if (to < from) throw new ApiError(400, "BAD_PERIOD", "기간이 올바르지 않습니다.");
  const start = kstMonthRange(from).start;
  const end = kstMonthRange(to).end;
  if (end.getTime() - start.getTime() > 24 * 31 * 86_400_000) throw new ApiError(400, "PERIOD_TOO_LONG", "기간은 최대 24개월입니다.");
  const rows = await db.contractSubmission.findMany({
    where: { ...liveAdFeeWhere, reviewedAt: { gte: start, lt: end } },
    select: {
      officeId: true, inquiryId: true, reviewedAt: true, contractDate: true, adFeePaidAmount: true, adFeePaidInFullOn: true, listing: { select: { listingNo: true } },
      contract: { select: { fees: { where: { side: FeeSide.AD_FEE }, select: { feeAmount: true, brokerVatAmount: true } } } },
    },
    orderBy: [{ reviewedAt: "asc" }, { id: "asc" }],
  });
  const names = await accountNames(db, rows.map((r) => ({ accountKind: AccountKind.OFFICE, accountId: r.officeId })));
  // tax-invoice facts of the office (read only): 사업자등록번호, 대표자 (brokerName), 과세 유형
  const offices = new Map(
    (await db.brokerOffice.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.officeId))] } }, select: { id: true, bizRegNo: true, brokerName: true, vatType: true } })).map((o) => [o.id, o]),
  );
  const officeFacts = (id: string) => {
    const o = offices.get(id);
    return { bizRegNo: o?.bizRegNo ?? "", representative: o?.brokerName ?? "", vatType: o?.vatType ?? null };
  };
  const byKey = new Map<string, { month: string; officeId: string; count: number; adFee: bigint; vat: bigint; paid: bigint; listingNos: string[] }>();
  const details: {
    month: string; officeId: string; officeName: string | null; inquiryId: string; listingNo: string; contractDate: string; confirmedAt: string;
    adFee: number; vat: number; total: number; paid: number; unpaid: number; paidInFullOn: string | null;
  }[] = [];
  for (const r of rows) {
    const fee = r.contract?.fees[0];
    if (!fee || !r.reviewedAt) continue;
    const month = kstMonthOf(r.reviewedAt);
    const key = `${month}|${r.officeId}`;
    const x = byKey.get(key) ?? { month, officeId: r.officeId, count: 0, adFee: ZERO, vat: ZERO, paid: ZERO, listingNos: [] };
    const vat = fee.brokerVatAmount ?? ZERO;
    x.count += 1;
    x.adFee += fee.feeAmount;
    x.vat += vat;
    x.paid += r.adFeePaidAmount;
    x.listingNos.push(r.listing.listingNo);
    byKey.set(key, x);
    details.push({
      month, officeId: r.officeId, officeName: names.get(`${AccountKind.OFFICE}:${r.officeId}`) ?? null, inquiryId: r.inquiryId, listingNo: r.listing.listingNo,
      contractDate: ymd(r.contractDate), confirmedAt: r.reviewedAt.toISOString(), adFee: moneyToApi(fee.feeAmount), vat: moneyToApi(vat), total: moneyToApi(fee.feeAmount + vat),
      paid: moneyToApi(r.adFeePaidAmount), unpaid: moneyToApi(fee.feeAmount + vat - r.adFeePaidAmount), paidInFullOn: r.adFeePaidInFullOn ? ymd(r.adFeePaidInFullOn) : null,
    });
  }
  const items = [...byKey.values()]
    .map((x) => ({
      month: x.month, officeId: x.officeId, officeName: names.get(`${AccountKind.OFFICE}:${x.officeId}`) ?? null, ...officeFacts(x.officeId), contracts: x.count,
      /** 물건 번호 of the contracts in this row */
      listingNos: x.listingNos,
      adFee: moneyToApi(x.adFee), vat: moneyToApi(x.vat), total: moneyToApi(x.adFee + x.vat), paid: moneyToApi(x.paid), unpaid: moneyToApi(x.adFee + x.vat - x.paid),
    }))
    .sort((a, c) => a.month.localeCompare(c.month) || (a.officeName ?? "").localeCompare(c.officeName ?? "") || a.officeId.localeCompare(c.officeId));
  const sum = (k: "contracts" | "adFee" | "vat" | "total" | "paid" | "unpaid") => items.reduce((a, i) => a + i[k], 0);
  return {
    from, to, basis: "CONFIRMED_MONTH" as const, items,
    totals: { contracts: sum("contracts"), adFee: sum("adFee"), vat: sum("vat"), total: sum("total"), paid: sum("paid"), unpaid: sum("unpaid") },
    /** one row per contract (format=csv-detail) */
    details: details.map((d) => ({ ...d, ...officeFacts(d.officeId) })),
  };
}

export const MONTHLY_CSV_COLUMNS = [
  "기준월(계약 확인)", "사무소", "사무소 ID", "사업자등록번호", "대표자 성명", "과세 유형", "물건 번호", "계약 건수", "광고료(공급가액)", "부가세", "합계", "입금액", "미수금",
] as const;
export const MONTHLY_DETAIL_CSV_COLUMNS = [
  "기준월(계약 확인)", "사무소", "사무소 ID", "사업자등록번호", "대표자 성명", "과세 유형", "물건 번호", "계약일", "계약 확인", "전액 입금일", "광고료(공급가액)", "부가세", "합계", "입금액", "미수금",
] as const;

const vatTypeKo = (v: string | null) => (v ? (VAT_TYPE_KO[v] ?? v) : "미입력");

/** CSV of monthlyAdFeeSummary (same cell quoting / BOM / CRLF as the archive manifest.csv — server/csv.ts) */
export function monthlyAdFeeCsv(s: Awaited<ReturnType<typeof monthlyAdFeeSummary>>): { filename: string; body: string } {
  const rows = s.items.map((i) => [i.month, i.officeName ?? "", i.officeId, i.bizRegNo, i.representative, vatTypeKo(i.vatType), i.listingNos.join(" "), i.contracts, i.adFee, i.vat, i.total, i.paid, i.unpaid]);
  const filename = s.from === s.to ? `ad-fee-monthly-${s.from}.csv` : `ad-fee-monthly-${s.from}_${s.to}.csv`;
  return { filename, body: csvDocument([MONTHLY_CSV_COLUMNS, ...rows]) };
}

/** per-contract CSV of monthlyAdFeeSummary (format=csv-detail) */
export function monthlyAdFeeDetailCsv(s: Awaited<ReturnType<typeof monthlyAdFeeSummary>>): { filename: string; body: string } {
  const rows = s.details.map((d) => [
    d.month, d.officeName ?? "", d.officeId, d.bizRegNo, d.representative, vatTypeKo(d.vatType), d.listingNo, d.contractDate, kstDateOfIso(d.confirmedAt), d.paidInFullOn ?? "",
    d.adFee, d.vat, d.total, d.paid, d.unpaid,
  ]);
  const filename = s.from === s.to ? `ad-fee-contracts-${s.from}.csv` : `ad-fee-contracts-${s.from}_${s.to}.csv`;
  return { filename, body: csvDocument([MONTHLY_DETAIL_CSV_COLUMNS, ...rows]) };
}

const kstDateOfIso = (iso: string) => new Date(new Date(iso).getTime() + 9 * 3_600_000).toISOString().slice(0, 10);

// ───────────────────────────── 계약 확인 대기 ─────────────────────────────

/**
 * GET /api/admin/settlement/submissions — ADMIN: contract submissions waiting for the operator's confirmation
 * (SUBMITTED), oldest first, with the office, 물건 번호, 계약일 and the ad fee entered by the office.
 */
export async function pendingContractSubmissions(db: Db, actor: Actor) {
  if (!can(actor.role, "settlement:manage")) throw forbidden();
  const rows = await db.contractSubmission.findMany({
    where: { status: "SUBMITTED" },
    select: { id: true, inquiryId: true, officeId: true, dealKind: true, contractDate: true, adFeeAmount: true, updatedAt: true, listing: { select: { listingNo: true } } },
    orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
    take: 500,
  });
  const names = await accountNames(db, rows.map((r) => ({ accountKind: AccountKind.OFFICE, accountId: r.officeId })));
  return {
    count: rows.length,
    items: rows.map((r) => ({
      submissionId: r.id, inquiryId: r.inquiryId, listingNo: r.listing.listingNo, officeId: r.officeId, officeName: names.get(`${AccountKind.OFFICE}:${r.officeId}`) ?? null,
      dealKind: r.dealKind, contractDate: ymd(r.contractDate), adFee: r.adFeeAmount === null ? null : moneyToApi(r.adFeeAmount), submittedAt: r.updatedAt.toISOString(),
    })),
  };
}

// ───────────────────────────── platform revenue ─────────────────────────────

/**
 * 부동산 광고 수익 by full-payment month (YYYY-MM): the platform's share (shares without a payee account: the platform row,
 * rounding remainder, UNRESOLVED_TO_PLATFORM) of FULLY PAID ad fees of live confirmed contracts, VAT excluded — the
 * month the contract became fully paid (same month as the QR store / interpreter shares). Also the gross ad fee, its
 * VAT and the number of contracts.
 */
export async function realEstateAdRevenueByMonth(db: DbLike, fromMonth: string, toMonth: string) {
  const from = new Date(`${fromMonth}-01T00:00:00.000Z`);
  const [y, m] = toMonth.split("-").map(Number);
  const end = new Date(Date.UTC(y!, m!, 1));
  const fees = await db.brokerageFee.findMany({
    where: { side: FeeSide.AD_FEE, contract: { currentForInquiryId: { not: null }, submission: { is: { status: "CONFIRMED", adFeePaidInFullOn: { gte: from, lt: end } } } } },
    select: { feeAmount: true, brokerVatAmount: true, splits: { where: { accountId: null }, select: { amount: true } }, contract: { select: { submission: { select: { adFeePaidInFullOn: true } } } } },
  });
  const out = new Map<string, { platform: bigint; gross: bigint; vat: bigint; count: number }>();
  for (const f of fees) {
    const month = ymd(f.contract.submission!.adFeePaidInFullOn!).slice(0, 7);
    const x = out.get(month) ?? { platform: ZERO, gross: ZERO, vat: ZERO, count: 0 };
    x.platform += f.splits.reduce((a, s) => a + s.amount, ZERO);
    x.gross += f.feeAmount;
    x.vat += f.brokerVatAmount ?? ZERO;
    x.count += 1;
    out.set(month, x);
  }
  return out;
}
