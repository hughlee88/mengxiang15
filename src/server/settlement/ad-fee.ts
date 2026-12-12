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
 * Payability: ADMIN records the ad fee as received (date, amount = ad fee + VAT, method, reference). AD_FEE shares are
 * payable from then on; their settlement month = month of the receipt date (a KST calendar date). Undo is allowed only
 * while no AD_FEE share of the contract is in a payout (also a DB trigger). Legacy contracts (no ad fee) keep their
 * splits and the payment-completion basis.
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
import { kstMonthOf } from "./months";
import { applyRounding, type RoundingRule } from "./rounding";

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

/** Settlement basis of a share: ad fee receipt date (AD_FEE) / payment completion (legacy). null = not yet. */
export function shareBasisAt(side: FeeSide | string, sub: { paymentCompletedAt: Date | null; adFeeReceivedOn?: Date | null } | null | undefined): Date | null {
  if (!sub) return null;
  return side === FeeSide.AD_FEE ? (sub.adFeeReceivedOn ?? null) : sub.paymentCompletedAt;
}

/** Settlement month (YYYY-MM) of a share; null while not payable. AD_FEE: month of the receipt date (already a KST date). */
export function shareSettleMonth(side: FeeSide | string, sub: { paymentCompletedAt: Date | null; adFeeReceivedOn?: Date | null } | null | undefined): string | null {
  if (!sub) return null;
  if (side === FeeSide.AD_FEE) return sub.adFeeReceivedOn ? ymd(sub.adFeeReceivedOn).slice(0, 7) : null;
  return sub.paymentCompletedAt ? kstMonthOf(sub.paymentCompletedAt) : null;
}

/** [start, end) instants of a KST period → [start, end) of the KST calendar dates (UTC-midnight Date values of @db.Date). */
export function kstDateRange(start: Date, end: Date): { gte: Date; lt: Date } {
  const H9 = 9 * 3_600_000;
  return { gte: new Date(start.getTime() + H9), lt: new Date(end.getTime() + H9) };
}

// ───────────────────────────── receipt (ADMIN) ─────────────────────────────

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
export const adFeeReceiptUndoSchema = z.object({ reason: z.string().trim().min(1, "취소 사유를 입력하세요.").max(300) }).strict();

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

/** amount the broker owes: ad fee + VAT (from the confirmed AD_FEE row) */
export const adFeeDue = (f: { feeAmount: bigint; brokerVatAmount: bigint | null }) => f.feeAmount + (f.brokerVatAmount ?? ZERO);

export function serializeAdFeeReceipt(s: { adFeeReceivedOn: Date | null; adFeeReceivedAmount: bigint | null; adFeeReceivedMethod: string | null; adFeeReceivedRef: string | null; adFeeReceivedBy: string | null; adFeeReceivedAt: Date | null }) {
  if (!s.adFeeReceivedOn) return null;
  return {
    receivedOn: ymd(s.adFeeReceivedOn), amount: moneyToApi(s.adFeeReceivedAmount), method: s.adFeeReceivedMethod, reference: s.adFeeReceivedRef,
    recordedBy: s.adFeeReceivedBy, recordedAt: s.adFeeReceivedAt?.toISOString() ?? null, settleMonth: ymd(s.adFeeReceivedOn).slice(0, 7),
  };
}

/**
 * POST /api/inquiries/:id/contract-submission/ad-fee-receipt {receivedOn, amount, method, reference?} — ADMIN
 * ("settlement:manage"). Full payment only: amount = ad fee + VAT. Returns warnings MONTH_ALREADY_CLOSED:<month> when the
 * receipt month is already closed (its shares wait for a reopen of that month).
 */
export async function recordAdFeeReceipt(db: Db, actor: Actor, inquiryId: string, body: unknown, ip?: string, now = new Date()) {
  if (!can(actor.role, "settlement:manage")) throw forbidden();
  const p = adFeeReceiptSchema.parse(body);
  if (p.receivedOn > kstYmd(now)) throw new ApiError(400, "RECEIVED_DATE_IN_FUTURE", "입금일은 오늘(한국 시간) 이후일 수 없습니다.");
  const warnings: string[] = [];
  await withSerializationRetry(() => db.$transaction(async (tx) => {
    const s = await lockSubmission(tx, inquiryId);
    if (s.status !== "CONFIRMED" || !s.contractId) throw new ApiError(409, "SUBMISSION_NOT_CONFIRMED", "운영자가 확인한 계약에만 광고료 입금을 기록합니다.");
    if (s.adFeeAmount === null) throw new ApiError(409, "NOT_AD_FEE_CONTRACT", "광고료가 없는 이전 방식 계약입니다.");
    if (s.adFeeReceivedOn) throw new ApiError(409, "ALREADY_RECEIVED", "이미 광고료 입금이 기록되어 있습니다.", { receivedOn: ymd(s.adFeeReceivedOn) });
    const fee = await adFeeRow(tx, s.contractId);
    if (!fee) throw new ApiError(409, "NOT_AD_FEE_CONTRACT", "광고료 정산 내역이 없는 계약입니다.");
    const due = adFeeDue(fee);
    if (p.amount !== due) throw new ApiError(400, "AMOUNT_MISMATCH", "입금액은 광고료 합계(부가세 포함)와 같아야 합니다 (부분 입금은 기록하지 않습니다).", { due: moneyToApi(due) });
    await tx.contractSubmission.update({
      where: { id: s.id },
      data: {
        adFeeReceivedOn: new Date(`${p.receivedOn}T00:00:00.000Z`), adFeeReceivedAmount: p.amount, adFeeReceivedMethod: p.method, adFeeReceivedRef: p.reference || null,
        adFeeReceivedBy: actor.id, adFeeReceivedAt: now,
      },
    });
    const month = p.receivedOn.slice(0, 7);
    if (await tx.settlementClosing.findUnique({ where: { month }, select: { id: true } })) warnings.push(`MONTH_ALREADY_CLOSED:${month}`);
    await writeAudit(tx, {
      actor, action: "contract.adFee.received", targetType: "contract_submission", targetId: s.id,
      after: { receivedOn: p.receivedOn, amount: p.amount, method: p.method, reference: p.reference ?? null, due }, ip,
    });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }));
  const s = await db.contractSubmission.findUniqueOrThrow({ where: { inquiryId } });
  return { receipt: serializeAdFeeReceipt(s), warnings };
}

/** POST …/ad-fee-receipt/undo {reason} — ADMIN: undo a wrong receipt record; 409 PAYOUT_LOCKED once a share is in a payout. */
export async function undoAdFeeReceipt(db: Db, actor: Actor, inquiryId: string, body: unknown, ip?: string) {
  if (!can(actor.role, "settlement:manage")) throw forbidden();
  const p = adFeeReceiptUndoSchema.parse(body);
  await withSerializationRetry(() => db.$transaction(async (tx) => {
    const s = await lockSubmission(tx, inquiryId);
    if (!s.adFeeReceivedOn) throw new ApiError(409, "NOT_RECEIVED", "광고료 입금 기록이 없습니다.");
    if (s.contractId) {
      await tx.$queryRaw`SELECT fs."id" FROM "fee_splits" fs JOIN "brokerage_fees" bf ON bf."id" = fs."fee_id" WHERE bf."contract_id" = ${s.contractId} ORDER BY fs."id" FOR UPDATE OF fs`;
      const locked = await tx.feeSplit.count({ where: { payoutId: { not: null }, fee: { contractId: s.contractId, side: FeeSide.AD_FEE } } });
      if (locked > 0) throw new ApiError(409, "PAYOUT_LOCKED", "이미 지급(월 결산)에 포함된 광고료라 입금 기록을 취소할 수 없습니다.", { paidShares: locked });
    }
    await tx.contractSubmission.update({
      where: { id: s.id },
      data: { adFeeReceivedOn: null, adFeeReceivedAmount: null, adFeeReceivedMethod: null, adFeeReceivedRef: null, adFeeReceivedBy: null, adFeeReceivedAt: null },
    });
    await writeAudit(tx, {
      actor, action: "contract.adFee.receiptUndone", targetType: "contract_submission", targetId: s.id,
      before: serializeAdFeeReceipt(s), after: { reason: p.reason }, ip,
    });
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }));
  return { receipt: null };
}

// ───────────────────────────── lists ─────────────────────────────

/**
 * stores/stats → settlement/reports → contract-settlement → this module: a static import of stores/stats here would close
 * that cycle and leave reports' `feeInclude` undefined at load time, so the period parser is loaded on first use.
 */
const periodParser = async () => (await import("../stores/stats")).parsePeriod;

export const adminAdFeeQuery = z
  .object({ status: z.enum(["awaiting", "received"]).optional(), from: z.iso.date().optional(), to: z.iso.date().optional() })
  .strict();

const adminInclude = {
  listing: { select: { listingNo: true } },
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

/**
 * GET /api/admin/settlement/ad-fees?status=awaiting|received&from&to — ADMIN. awaiting: every confirmed live ad-fee
 * contract without a receipt (no period); received: receipts dated in the KST period.
 */
export async function listAdFees(db: Db, actor: Actor, q: unknown, now = new Date()) {
  if (!can(actor.role, "settlement:manage")) throw forbidden();
  const b = adminAdFeeQuery.parse(q);
  const status = b.status ?? "awaiting";
  const p = (await periodParser())(b, now);
  const base: Prisma.ContractSubmissionWhereInput = { status: "CONFIRMED", adFeeAmount: { not: null }, contract: { is: { currentForInquiryId: { not: null } } } };
  const where: Prisma.ContractSubmissionWhereInput =
    status === "awaiting" ? { ...base, adFeeReceivedOn: null } : { ...base, adFeeReceivedOn: { gte: new Date(`${p.from}T00:00:00.000Z`), lte: new Date(`${p.to}T00:00:00.000Z`) } };
  const rows = await db.contractSubmission.findMany({ where, include: adminInclude, orderBy: status === "awaiting" ? { reviewedAt: "asc" } : { adFeeReceivedOn: "desc" }, take: 500 });
  const names = await accountNames(db, [
    ...rows.flatMap((r) => r.contract?.fees.flatMap((f) => f.splits) ?? []),
    ...rows.map((r) => ({ accountKind: AccountKind.OFFICE, accountId: r.officeId })),
  ]);
  const items = rows.map((r) => {
    const fee = r.contract?.fees[0] ?? null;
    const amount = fee?.feeAmount ?? r.adFeeAmount ?? ZERO;
    const vat = fee?.brokerVatAmount ?? ZERO;
    return {
      inquiryId: r.inquiryId, submissionId: r.id, contractId: r.contractId, listingNo: r.listing.listingNo, officeId: r.officeId,
      officeName: names.get(`${AccountKind.OFFICE}:${r.officeId}`) ?? null, contractDate: ymd(r.contractDate), confirmedAt: r.reviewedAt?.toISOString() ?? null,
      adFee: moneyToApi(amount), vat: moneyToApi(vat), total: moneyToApi(amount + vat), receipt: serializeAdFeeReceipt(r),
      inPayout: !!fee?.splits.some((s) => s.payoutId),
      shares: (fee?.splits ?? []).map((s) => ({
        partyCode: s.partyType.code, partyName: s.partyType.nameKo, ratioBp: s.ratioBp, amount: moneyToApi(s.amount), isRemainder: s.isRemainder, note: s.note,
        accountName: s.accountKind && s.accountId ? (names.get(`${s.accountKind}:${s.accountId}`) ?? null) : null,
      })),
    };
  });
  return {
    status,
    period: status === "received" ? { from: p.from, to: p.to } : null,
    items,
    totals: { count: items.length, adFee: items.reduce((a, i) => a + i.adFee, 0), vat: items.reduce((a, i) => a + i.vat, 0), total: items.reduce((a, i) => a + i.total, 0) },
  };
}

export type BrokerAdFeeStatus = "REVIEW" | "REJECTED" | "AWAITING" | "RECEIVED";

/**
 * GET /api/broker/settlement — BROKER: the office's ad fees (광고료) per contract submission: 물건 번호, 계약일, 광고료, 부가세,
 * 합계, 상태 (확인 대기 / 반려 / 입금 대기 / 입금 확인). Basis date in the period: receipt date when received, else 계약일.
 * Never shows the QR store / interpreter shares or other offices. Unconfirmed submissions show the VAT at today's rate.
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
      OR: [{ adFeeReceivedOn: { gte: dfrom, lte: dto } }, { adFeeReceivedOn: null, contractDate: { gte: dfrom, lte: dto } }],
    },
    select: {
      id: true, inquiryId: true, status: true, contractDate: true, adFeeAmount: true, adFeeReceivedOn: true,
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
    const status: BrokerAdFeeStatus = r.status === "SUBMITTED" ? "REVIEW" : r.status === "REJECTED" ? "REJECTED" : r.adFeeReceivedOn ? "RECEIVED" : "AWAITING";
    return {
      inquiryId: r.inquiryId, listingNo: r.listing.listingNo, contractDate: ymd(r.contractDate),
      adFee: moneyToApi(amount), vat: moneyToApi(vat), total: moneyToApi(amount + vat), status, receivedOn: r.adFeeReceivedOn ? ymd(r.adFeeReceivedOn) : null,
      /** VAT not yet fixed (submission not confirmed) */
      estimated: !fee,
    };
  });
  const sum = (f: (i: (typeof items)[number]) => boolean) => items.filter(f).reduce((a, i) => a + i.total, 0);
  return {
    period: { from: p.from, to: p.to },
    items,
    totals: {
      count: items.length,
      adFee: items.reduce((a, i) => a + i.adFee, 0),
      vat: items.reduce((a, i) => a + i.vat, 0),
      total: items.reduce((a, i) => a + i.total, 0),
      review: sum((i) => i.status === "REVIEW"),
      awaiting: sum((i) => i.status === "AWAITING"),
      received: sum((i) => i.status === "RECEIVED"),
    },
    note: "광고료는 부가세 별도이며, 운영자가 계약을 확인한 뒤 합계(광고료 + 부가세)를 운영자가 알려 준 계좌로 보내 주세요(송금할 때 통장 표시에 물건 번호). 기준일: 입금 확인일, 입금 전에는 계약일.",
  };
}

// ───────────────────────────── platform revenue ─────────────────────────────

/**
 * 부동산 광고 수익 by receipt month (YYYY-MM): the platform's share (shares without a payee account: the platform row,
 * rounding remainder, UNRESOLVED_TO_PLATFORM) of RECEIVED ad fees of live confirmed contracts, VAT excluded. Also the
 * gross ad fee, its VAT and the number of contracts.
 */
export async function realEstateAdRevenueByMonth(db: DbLike, fromMonth: string, toMonth: string) {
  const from = new Date(`${fromMonth}-01T00:00:00.000Z`);
  const [y, m] = toMonth.split("-").map(Number);
  const end = new Date(Date.UTC(y!, m!, 1));
  const fees = await db.brokerageFee.findMany({
    where: { side: FeeSide.AD_FEE, contract: { currentForInquiryId: { not: null }, submission: { is: { status: "CONFIRMED", adFeeReceivedOn: { gte: from, lt: end } } } } },
    select: { feeAmount: true, brokerVatAmount: true, splits: { where: { accountId: null }, select: { amount: true } }, contract: { select: { submission: { select: { adFeeReceivedOn: true } } } } },
  });
  const out = new Map<string, { platform: bigint; gross: bigint; vat: bigint; count: number }>();
  for (const f of fees) {
    const month = ymd(f.contract.submission!.adFeeReceivedOn!).slice(0, 7);
    const x = out.get(month) ?? { platform: ZERO, gross: ZERO, vat: ZERO, count: 0 };
    x.platform += f.splits.reduce((a, s) => a + s.amount, ZERO);
    x.gross += f.feeAmount;
    x.vat += f.brokerVatAmount ?? ZERO;
    x.count += 1;
    out.set(month, x);
  }
  return out;
}
