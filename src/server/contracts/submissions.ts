/**
 * 계약 내용 제출 (HANDOFF 공인중개사 업무 흐름 3): the broker records the signed contract (dates, amounts, payment
 * completion, 계약서 사본) on an inquiry of their office's listing; ADMIN confirms → a Contract is created with the fee
 * rule snapshot and the payees in force at confirmation (createContract), and the inquiry gets contractedAt / paidAt.
 * A legacy contract of the inquiry (no confirmed submission) is superseded, never edited; a confirmed one is final.
 * Settlement (W4) pays the split shares — incl. the QR store share — only for CONFIRMED submissions with payment done.
 */
import { moneyToApi } from "@/lib/money";
import { writeAudit } from "../audit";
import { ApiError, forbidden, notFound } from "../errors";
import { Prisma, type ContractSubmission, type Db, type RawAsset, type Tx } from "../db";
import { withSerializationRetry } from "../db/retry";
import { can } from "../rbac/permissions";
import type { Actor } from "../rbac/ownership";
import { serializeRawAsset } from "../raw/service";
import { createContract, resolveContractPayees, type PayeeSnapshot } from "../settlement/contracts";
import { accountNames, agreedRatesOf, assertFeeFields, buildFeeInputs, contractSettlement, persistContractSettlement, type ContractFeeInputs } from "../settlement/contract-settlement";
import { computeBrokerageFee, isOfficetel, resolvePayee, splitFee, suggestOfficetelQualified, unresolvedShareRule, type FeeSnapshot } from "../settlement/engine";
import { buildFeeRuleSnapshot, getFeeRuleVersionAt } from "../settlement/fee-rules";
import { notifyContractRejected, notifyContractSubmitted } from "../notify/service";
import {
  confirmSchema, rejectSchema, submissionAdminPatchSchema, submissionCreateSchema, submissionPatchSchema, toDate, validateSubmissionValues,
  type SubmissionValues,
} from "./validate";

type DbLike = Db | Tx;
type SubmissionFull = ContractSubmission & { document: RawAsset | null };

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

export function serializeSubmission(s: SubmissionFull) {
  return {
    id: s.id,
    inquiryId: s.inquiryId,
    listingId: s.listingId,
    officeId: s.officeId,
    submittedBy: s.submittedBy,
    dealKind: s.dealKind,
    contractDate: day(s.contractDate),
    deposit: moneyToApi(s.deposit),
    monthlyRent: moneyToApi(s.monthlyRent),
    annualRent: moneyToApi(s.annualRent),
    salePrice: moneyToApi(s.salePrice),
    officetelQualified: s.officetelQualified,
    agreedRateBp: agreedRatesOf(s.agreedRateBp),
    feeCollectedFrom: s.feeCollectedFrom,
    brokerVatIncluded: s.brokerVatIncluded,
    leaseStart: day(s.leaseStart),
    leaseEnd: day(s.leaseEnd),
    paymentCompletedAt: s.paymentCompletedAt?.toISOString() ?? null,
    document: s.document ? serializeRawAsset(s.document) : null,
    note: s.note,
    status: s.status,
    reviewedBy: s.reviewedBy,
    reviewedAt: s.reviewedAt?.toISOString() ?? null,
    rejectReason: s.rejectReason,
    contractId: s.contractId,
    /** confirmed by ADMIN and payment completed → split shares (incl. QR store) become payable */
    payable: s.status === "CONFIRMED" && s.paymentCompletedAt !== null,
    /** broker may still edit (SUBMITTED / REJECTED) — UI hint; the server re-checks */
    editable: s.status !== "CONFIRMED",
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
  };
}

/**
 * Inquiry → its listing. Only RENT / ESTATE inquiries about a listing qualify. ADMIN: any; BROKER: only when the
 * listing belongs to their office (404 otherwise, so other offices' inquiry ids are not confirmed).
 */
async function loadInquiryScope(db: DbLike, actor: Actor, inquiryId: string) {
  const inq = await db.inquiry.findUnique({
    where: { id: inquiryId },
    select: { id: true, kind: true, targetType: true, targetId: true, officeId: true, status: true, storeId: true },
  });
  if (!inq) throw notFound();
  const listing =
    inq.targetType === "listing" && inq.targetId
      ? await db.listing.findUnique({ where: { id: inq.targetId }, select: { id: true, listingNo: true, officeId: true, sec: true, objType: true, ptype: true, areaM2: true } })
      : null;
  if (actor.role === "BROKER") {
    if (!listing || !actor.officeId || listing.officeId !== actor.officeId || (inq.officeId && inq.officeId !== actor.officeId)) throw notFound();
  } else if (actor.role !== "ADMIN") throw forbidden();
  if (!listing || (inq.kind !== "RENT" && inq.kind !== "ESTATE"))
    throw new ApiError(409, "INQUIRY_NOT_LISTING", "매물(임대·부동산) 문의에만 계약 내용을 입력할 수 있습니다.");
  return { inq, listing };
}

const include = { document: true } as const;

/** CONTRACT_SUBMITTED_V1 → ADMIN users (outbox row in the same transaction) */
async function notifySubmitted(tx: Tx, inquiryId: string, submissionId: string, listing: { listingNo: string; officeId: string }, at: Date) {
  const office = await tx.brokerOffice.findUnique({ where: { id: listing.officeId }, select: { name: true } });
  await notifyContractSubmitted(tx, { inquiryId, submissionId, listingNo: listing.listingNo, officeName: office?.name ?? "", at });
}

async function loadSubmission(db: DbLike, inquiryId: string) {
  return db.contractSubmission.findUnique({ where: { inquiryId }, include });
}

/** The contract-copy document must be this listing's contract upload (raw, purpose=contract, kind=document). */
async function assertDocument(db: DbLike, docId: string, listingId: string, submissionId: string | null) {
  const d = await db.rawAsset.findUnique({ where: { id: docId }, include: { contractSubmissions: { select: { id: true } } } });
  if (!d || d.listingId !== listingId) throw new ApiError(400, "DOCUMENT_INVALID", "이 매물의 계약서 사본 파일이 아닙니다.");
  if (d.purpose !== "contract" || d.kind !== "document") throw new ApiError(400, "DOCUMENT_INVALID", "계약서 사본은 계약서 업로드(purpose=contract)로 올린 파일이어야 합니다.");
  if (d.status === "discarded") throw new ApiError(400, "DOCUMENT_INVALID", "삭제된 파일입니다.");
  if (d.contractSubmissions.some((s) => s.id !== submissionId)) throw new ApiError(409, "DOCUMENT_IN_USE", "다른 계약에 연결된 파일입니다.");
}

async function setDocumentStatus(tx: Tx, prevId: string | null, nextId: string | null) {
  if (prevId === nextId) return;
  if (prevId) await tx.rawAsset.updateMany({ where: { id: prevId, status: "in_use" }, data: { status: "uploaded" } });
  if (nextId) await tx.rawAsset.updateMany({ where: { id: nextId, status: "uploaded" }, data: { status: "in_use" } });
}

function valuesOf(s: ContractSubmission): SubmissionValues {
  return {
    dealKind: s.dealKind, contractDate: s.contractDate, deposit: s.deposit, monthlyRent: s.monthlyRent, salePrice: s.salePrice,
    leaseStart: s.leaseStart, leaseEnd: s.leaseEnd, paymentCompletedAt: s.paymentCompletedAt, documentRawAssetId: s.documentRawAssetId, note: s.note,
    annualRent: s.annualRent, officetelQualified: s.officetelQualified, agreedRateBp: agreedRatesOf(s.agreedRateBp), feeCollectedFrom: s.feeCollectedFrom,
    brokerVatIncluded: s.brokerVatIncluded,
  };
}

type ListingFacts = { objType: string | null; ptype: string | null; areaM2: Prisma.Decimal | null };

/** DB columns of the fee-related submission values */
function feeColumns(v: SubmissionValues) {
  return { agreedRateBp: Object.keys(v.agreedRateBp).length ? (v.agreedRateBp as Prisma.InputJsonValue) : Prisma.DbNull };
}

/**
 * 중개보수 미리 계산 with the fee rule version in force NOW (the confirmed contract uses the version in force at
 * confirmation). ADMIN additionally gets the share preview with the payees resolved now.
 * Throws the engine / fee-field errors (422 AGREED_RATE_REQUIRED / AGREED_RATE_EXCEEDS_MAX / PROPERTY_CLASS_UNKNOWN, 400 …).
 */
export async function computeFeePreview(db: DbLike, v: SubmissionValues, listing: ListingFacts, opts: { inquiryId: string; withShares: boolean }) {
  const version = await getFeeRuleVersionAt(db);
  if (!version) throw new ApiError(500, "FEE_RULES_MISSING", "적용할 수수료 규칙 버전이 없습니다.");
  const snap = (await buildFeeRuleSnapshot(db, version)) as unknown as FeeSnapshot;
  const inputs = await buildFeeInputs(db, v, listing);
  const r = computeBrokerageFee(snap, {
    dealKind: v.dealKind, deposit: v.deposit, monthlyRent: v.monthlyRent, annualRent: v.annualRent, salePrice: v.salePrice,
    propertyClass: inputs.propertyClass, paySides: inputs.paySides, agreedRateBp: inputs.agreedRateBp, brokerVatBp: inputs.brokerVatBp,
  });
  const payees = opts.withShares ? (await resolveContractPayees(db, opts.inquiryId, v.dealKind, snap)).payees : null;
  const out = {
    feeRuleVersion: version.version,
    propertyClass: inputs.propertyClass,
    paySides: inputs.paySides,
    transactionAmount: moneyToApi(r.transaction.amount),
    basis: Object.fromEntries(Object.entries(r.transaction.basis).map(([k, x]) => [k, typeof x === "bigint" ? moneyToApi(x) : x])),
    sides: r.sides.map((sf) => {
      const rows = snap.splits.filter((x) => x.dealKind === v.dealKind && x.payerSide === sf.side);
      const shares =
        payees && sf.status === "OK" && rows.length
          ? splitFee(sf.fee, rows, snap.rounding, snap.remainderPartyTypeId, (id) => {
              const p = payees.parties.find((x) => x.partyTypeId === id);
              return p ? { accountKind: p.accountKind, accountId: p.accountId } : resolvePayee(snap.partyTypes[id]?.resolver ?? "MANUAL", payees.sources);
            }, { unresolvedShareTo: unresolvedShareRule(snap), resolverOf: (id) => snap.partyTypes[id]?.resolver }).map((x) => ({ partyTypeId: x.partyTypeId, partyCode: snap.partyTypes[x.partyTypeId]?.code ?? null, partyName: snap.partyTypes[x.partyTypeId]?.nameKo ?? null, ratioBp: x.ratioBp, amount: moneyToApi(x.amount), isRemainder: x.isRemainder, accountKind: x.accountKind, accountId: x.accountId, note: x.note }))
          : null;
      return {
        side: sf.side, status: sf.status === "OK" && rows.length === 0 ? "RULES_MISSING" : sf.status, maxRateBp: sf.maxRateBp, agreedRateBp: sf.agreedRateBp,
        rateAppliedBp: sf.rateAppliedBp, negotiable: sf.bracket?.negotiable === true, capAmount: moneyToApi(sf.capAmount), capApplied: sf.capApplied,
        feeAmount: moneyToApi(sf.fee), brokerVatAmount: moneyToApi(sf.vatAmount), lines: [...r.transaction.lines, ...sf.lines], shares,
      };
    }),
  };
  // payee display names (office name, "store name (code)", user name) instead of internal ids
  const shares = out.sides.flatMap((sd) => sd.shares ?? []);
  const names = shares.length ? await accountNames(db, shares) : new Map<string, string>();
  return {
    ...out,
    sides: out.sides.map((sd) => ({
      ...sd,
      shares: sd.shares?.map((x) => ({ ...x, accountName: x.accountKind && x.accountId ? (names.get(`${x.accountKind}:${x.accountId}`) ?? null) : null })) ?? null,
    })),
  };
}

/** feePreview for GET: the preview or the error that blocks it (so the form can show it). */
async function feePreviewOrError(db: DbLike, v: SubmissionValues, listing: ListingFacts, opts: { inquiryId: string; withShares: boolean }) {
  try {
    return await computeFeePreview(db, v, listing, opts);
  } catch (e) {
    if (e instanceof ApiError) return { error: { code: e.code, message: e.message, details: e.details ?? null } };
    throw e;
  }
}

/** Submit / patch: fee fields must fit the listing and the CURRENT brackets (agreed rate required / ≤ max). */
async function assertFeeInputsNow(db: DbLike, v: SubmissionValues, listing: ListingFacts, inquiryId: string) {
  assertFeeFields(v, listing);
  await computeFeePreview(db, v, listing, { inquiryId, withShares: false });
}

/** officetel listings: default suggestion of officetelQualified (area ≤ version's officetelMaxAreaM2); broker confirms */
async function officetelSuggestion(db: DbLike, listing: ListingFacts) {
  if (!isOfficetel(listing)) return null;
  const v = await getFeeRuleVersionAt(db);
  return { suggested: suggestOfficetelQualified(listing.areaM2 ? listing.areaM2.toString() : null, v?.officetelMaxAreaM2), areaM2: listing.areaM2?.toString() ?? null, maxAreaM2: v?.officetelMaxAreaM2 ?? null };
}

/**
 * Default of brokerVatIncluded (중개보수 부가세 별도 수령) for a NEW submission, from the office's 과세 유형:
 * 일반과세자 (GENERAL) → true, 간이과세자 (SIMPLIFIED) → false, not set → false (previous behaviour). Only a default:
 * the broker can change it on every submission.
 */
export function defaultBrokerVatIncluded(vatType: "GENERAL" | "SIMPLIFIED" | null | undefined): boolean {
  return vatType === "GENERAL";
}

async function officeVatType(db: DbLike, officeId: string) {
  return (await db.brokerOffice.findUnique({ where: { id: officeId }, select: { vatType: true } }))?.vatType ?? null;
}

/** GET /api/inquiries/:id/contract-submission — ADMIN, BROKER (own office). `submission` is null when none yet. */
export async function getContractSubmission(db: Db, actor: Actor, inquiryId: string) {
  if (!can(actor.role, "contract:read")) throw forbidden();
  const { inq, listing } = await loadInquiryScope(db, actor, inquiryId);
  const s = await loadSubmission(db, inquiryId);
  let contract: (ReturnType<typeof serializeContract> & { confirmNote: string | null }) | null = null;
  if (s?.contractId) {
    const c = await db.contract.findUnique({
      where: { id: s.contractId },
      select: { id: true, createdAt: true, supersedesId: true, payeeSnapshot: true, feeRuleVersion: { select: { version: true } } },
    });
    if (c) {
      const log = await db.auditLog.findFirst({
        where: { action: "contract.submission.confirm", targetType: "contract_submission", targetId: s.id },
        orderBy: { at: "desc" },
        select: { after: true },
      });
      const after = (log?.after ?? null) as { note?: string | null } | null;
      contract = { ...serializeContract(c), confirmNote: after?.note ?? null };
    }
  }
  let settlement: Awaited<ReturnType<typeof contractSettlement>> | null = null;
  if (s?.contractId && s.status === "CONFIRMED") {
    settlement = await contractSettlement(db, s.contractId, s.paymentCompletedAt);
    // BROKER: fee amounts + only the office's own shares
    if (actor.role === "BROKER") settlement = settlement.map((f) => ({ ...f, splits: f.splits.filter((x) => x.accountKind === "OFFICE" && x.accountId === actor.officeId) }));
  }
  const vatType = await officeVatType(db, listing.officeId);
  const feePreview = s && s.status !== "CONFIRMED" ? await feePreviewOrError(db, valuesOf(s), listing, { inquiryId: inq.id, withShares: actor.role === "ADMIN" }) : null;
  return {
    inquiryId: inq.id, listingId: listing.id, listingNo: listing.listingNo, submission: s ? serializeSubmission(s) : null, contract,
    /** confirmed: persisted fees + shares (BROKER: own office's shares only) */
    settlement,
    /** not yet confirmed: computed with the rules in force now ({ error } when the inputs are incomplete) */
    feePreview,
    /** officetel listings: { suggested, areaM2, maxAreaM2 } — default for officetelQualified; null otherwise */
    officetel: await officetelSuggestion(db, listing),
    /** office 과세 유형 and the resulting default of brokerVatIncluded for a new submission (editable) */
    officeVatType: vatType,
    brokerVatDefault: defaultBrokerVatIncluded(vatType),
  };
}

/** POST /api/inquiries/:id/contract-submission/preview — same body as the create; nothing is saved. ADMIN, BROKER (own office). */
export async function previewContractFee(db: Db, actor: Actor, inquiryId: string, body: unknown) {
  if (!can(actor.role, "contract:submit") && !can(actor.role, "contract:review")) throw forbidden();
  const b = submissionCreateSchema.parse(body);
  const { inq, listing } = await loadInquiryScope(db, actor, inquiryId);
  const v = valuesFromCreate(b, defaultBrokerVatIncluded(await officeVatType(db, listing.officeId)));
  validateSubmissionValues(v);
  return computeFeePreview(db, v, listing, { inquiryId: inq.id, withShares: actor.role === "ADMIN" });
}

function valuesFromCreate(b: ReturnType<typeof submissionCreateSchema.parse>, brokerVatDefault: boolean): SubmissionValues {
  return {
    dealKind: b.dealKind, contractDate: toDate(b.contractDate), deposit: b.deposit ?? null, monthlyRent: b.monthlyRent ?? null, salePrice: b.salePrice ?? null,
    leaseStart: b.leaseStart ? toDate(b.leaseStart) : null, leaseEnd: b.leaseEnd ? toDate(b.leaseEnd) : null,
    paymentCompletedAt: b.paymentCompletedAt ? new Date(b.paymentCompletedAt) : null, documentRawAssetId: b.documentRawAssetId ?? null, note: (b.note ?? "").trim(),
    annualRent: b.annualRent ?? null, officetelQualified: b.officetelQualified ?? null, agreedRateBp: b.agreedRateBp ?? {},
    feeCollectedFrom: b.feeCollectedFrom ?? "BOTH", brokerVatIncluded: b.brokerVatIncluded ?? brokerVatDefault,
  };
}

/** POST /api/inquiries/:id/contract-submission — BROKER (own office listing). One per inquiry. */
export async function submitContract(db: Db, actor: Actor, inquiryId: string, body: unknown, ip?: string) {
  if (!can(actor.role, "contract:submit")) throw forbidden("계약 내용은 담당 공인중개사가 입력합니다.");
  const b = submissionCreateSchema.parse(body);
  const { listing } = await loadInquiryScope(db, actor, inquiryId);
  const v = valuesFromCreate(b, defaultBrokerVatIncluded(await officeVatType(db, listing.officeId)));
  validateSubmissionValues(v);
  await assertFeeInputsNow(db, v, listing, inquiryId);
  const created = await db.$transaction(async (tx) => {
    if (await tx.contractSubmission.findUnique({ where: { inquiryId }, select: { id: true } }))
      throw new ApiError(409, "SUBMISSION_EXISTS", "이미 제출한 계약 내용이 있습니다. 수정(PATCH)하세요.");
    if (v.documentRawAssetId) await assertDocument(tx, v.documentRawAssetId, listing.id, null);
    const s = await tx.contractSubmission.create({
      data: { inquiryId, listingId: listing.id, officeId: listing.officeId, submittedBy: actor.id, status: "SUBMITTED", ...v, ...feeColumns(v) },
      include,
    });
    await setDocumentStatus(tx, null, v.documentRawAssetId);
    await writeAudit(tx, { actor, action: "contract.submission.create", targetType: "contract_submission", targetId: s.id, after: { ...s, document: undefined, listingNo: listing.listingNo }, ip });
    await notifySubmitted(tx, inquiryId, s.id, listing, s.updatedAt);
    return s;
  });
  return serializeSubmission((await loadSubmission(db, created.inquiryId))!);
}

/**
 * PATCH /api/inquiries/:id/contract-submission
 *  - BROKER (own office): any field while SUBMITTED / REJECTED; editing a REJECTED one re-submits it.
 *  - ADMIN: only after CONFIRMED, only {paymentCompletedAt, reason} (payment completed after confirmation).
 */
export async function patchContractSubmission(db: Db, actor: Actor, inquiryId: string, body: unknown, ip?: string) {
  if (!can(actor.role, "contract:submit") && !can(actor.role, "contract:review")) throw forbidden();
  const { inq, listing } = await loadInquiryScope(db, actor, inquiryId);
  const cur = await loadSubmission(db, inquiryId);
  if (!cur) throw notFound("제출된 계약 내용이 없습니다.");

  if (actor.role === "ADMIN") {
    const b = submissionAdminPatchSchema.parse(body);
    if (cur.status !== "CONFIRMED") throw new ApiError(409, "SUBMISSION_NOT_CONFIRMED", "운영자는 확인된 계약의 대금 집행 시각만 기록합니다. 내용 수정은 중개사가 합니다.");
    const paid = b.paymentCompletedAt ? new Date(b.paymentCompletedAt) : null;
    validateSubmissionValues({ ...valuesOf(cur), paymentCompletedAt: paid });
    // Mutually exclusive with a month close (payouts.closeMonth): lock the submission row, then the contract's shares
    // (same order as the close), SERIALIZABLE, retried once on a serialization failure. The payment time is re-read under
    // the lock. DB guard: trigger contract_submissions_payment_payout_month (PAYOUT_MONTH_MISMATCH).
    await withSerializationRetry(() => db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "contract_submissions" WHERE "id" = ${cur.id} FOR UPDATE`;
      const fresh = await tx.contractSubmission.findUniqueOrThrow({ where: { id: cur.id }, select: { paymentCompletedAt: true, contractId: true, status: true } });
      if (fresh.status !== "CONFIRMED") throw new ApiError(409, "SUBMISSION_NOT_CONFIRMED", "운영자는 확인된 계약의 대금 집행 시각만 기록합니다. 내용 수정은 중개사가 합니다.");
      if (fresh.contractId) {
        await tx.$queryRaw`SELECT fs."id" FROM "fee_splits" fs JOIN "brokerage_fees" bf ON bf."id" = fs."fee_id" WHERE bf."contract_id" = ${fresh.contractId} ORDER BY fs."id" FOR UPDATE OF fs`;
      }
      // W4 linkage: once any fee share of this contract is in a payout, the payment record that made it payable is fixed
      if (fresh.paymentCompletedAt && paid?.getTime() !== fresh.paymentCompletedAt.getTime() && fresh.contractId) {
        const locked = await tx.feeSplit.count({ where: { payoutId: { not: null }, fee: { contractId: fresh.contractId } } });
        if (locked > 0) throw new ApiError(409, "PAYOUT_LOCKED", "이미 지급(정산)에 포함된 계약이라 대금 집행 시각을 바꾸거나 지울 수 없습니다.", { paidShares: locked });
      }
      await tx.contractSubmission.update({ where: { id: cur.id }, data: { paymentCompletedAt: paid } });
      await tx.inquiry.update({ where: { id: inq.id }, data: { paidAt: paid } });
      await writeAudit(tx, { actor, action: "contract.submission.payment", targetType: "contract_submission", targetId: cur.id, before: { paymentCompletedAt: fresh.paymentCompletedAt }, after: { paymentCompletedAt: paid, reason: b.reason }, ip });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }));
    return serializeSubmission((await loadSubmission(db, inquiryId))!);
  }

  if (!can(actor.role, "contract:submit")) throw forbidden();
  if (cur.status === "CONFIRMED") throw new ApiError(409, "SUBMISSION_CONFIRMED", "운영자가 확인한 계약은 수정할 수 없습니다. 운영자에게 문의하세요.");
  const b = submissionPatchSchema.parse(body);
  const next: SubmissionValues = { ...valuesOf(cur) };
  if (b.dealKind !== undefined) next.dealKind = b.dealKind;
  if (b.contractDate !== undefined) next.contractDate = toDate(b.contractDate);
  if (b.deposit !== undefined) next.deposit = b.deposit;
  if (b.monthlyRent !== undefined) next.monthlyRent = b.monthlyRent;
  if (b.salePrice !== undefined) next.salePrice = b.salePrice;
  if (b.leaseStart !== undefined) next.leaseStart = b.leaseStart ? toDate(b.leaseStart) : null;
  if (b.leaseEnd !== undefined) next.leaseEnd = b.leaseEnd ? toDate(b.leaseEnd) : null;
  if (b.paymentCompletedAt !== undefined) next.paymentCompletedAt = b.paymentCompletedAt ? new Date(b.paymentCompletedAt) : null;
  if (b.documentRawAssetId !== undefined) next.documentRawAssetId = b.documentRawAssetId;
  if (b.note !== undefined) next.note = b.note.trim();
  if (b.annualRent !== undefined) next.annualRent = b.annualRent;
  if (b.officetelQualified !== undefined) next.officetelQualified = b.officetelQualified;
  if (b.agreedRateBp !== undefined) next.agreedRateBp = b.agreedRateBp ?? {};
  if (b.feeCollectedFrom !== undefined) next.feeCollectedFrom = b.feeCollectedFrom;
  if (b.brokerVatIncluded !== undefined) next.brokerVatIncluded = b.brokerVatIncluded;
  validateSubmissionValues(next);
  await assertFeeInputsNow(db, next, listing, inquiryId);
  await db.$transaction(async (tx) => {
    if (next.documentRawAssetId && next.documentRawAssetId !== cur.documentRawAssetId) await assertDocument(tx, next.documentRawAssetId, listing.id, cur.id);
    // optimistic concurrency: an ADMIN confirm in between wins
    const r = await tx.contractSubmission.updateMany({
      where: { id: cur.id, status: cur.status, updatedAt: cur.updatedAt },
      data: { ...next, ...feeColumns(next), status: "SUBMITTED", rejectReason: null, reviewedBy: null, reviewedAt: null, submittedBy: actor.id },
    });
    if (r.count !== 1) throw new ApiError(409, "STATUS_CHANGED", "다른 사용자가 먼저 처리했습니다. 새로고침 후 다시 시도하세요.");
    await setDocumentStatus(tx, cur.documentRawAssetId, next.documentRawAssetId);
    await writeAudit(tx, {
      actor, action: cur.status === "REJECTED" ? "contract.submission.resubmit" : "contract.submission.edit", targetType: "contract_submission", targetId: cur.id,
      before: { ...valuesOf(cur), status: cur.status, rejectReason: cur.rejectReason }, after: { ...next, status: "SUBMITTED" }, ip,
    });
    // a re-submission after rejection asks ADMIN to review again (plain edits of a pending submission do not re-notify)
    if (cur.status === "REJECTED") await notifySubmitted(tx, inquiryId, cur.id, listing, new Date());
  });
  return serializeSubmission((await loadSubmission(db, inquiryId))!);
}

/** Contract → API shape for the confirm response (incl. the frozen payees). */
function serializeContract(c: { id: string; createdAt: Date; supersedesId: string | null; payeeSnapshot: unknown; feeRuleVersion: { version: number } }) {
  return { id: c.id, feeRuleVersion: c.feeRuleVersion.version, createdAt: c.createdAt.toISOString(), supersedesId: c.supersedesId, payees: (c.payeeSnapshot ?? null) as PayeeSnapshot | null };
}

/**
 * POST …/confirm — ADMIN. Creates the Contract with the fee rule snapshot and payees in force NOW, links it, and sets
 * the inquiry's contract fields. A 계약서 사본 is required.
 * Existing live contract of the inquiry:
 *  - linked to a CONFIRMED submission → 409 CONTRACT_ALREADY_CONFIRMED (final; changes go through override + reason).
 *  - legacy (no confirmed submission) → superseded in the same transaction: the old row keeps its snapshot/amounts as
 *    history (current_for_inquiry_id → NULL, superseded_at), the new row has supersedes_id → old. Refused with
 *    409 PAYOUT_LOCKED if a share of the old contract was already paid out.
 * Returns warnings (SALE_RULES_MISSING, PAYEE_UNRESOLVED:<code>, LEGACY_OVERRIDE_NOT_CARRIED).
 */
export async function confirmContractSubmission(db: Db, actor: Actor, inquiryId: string, body: unknown, ip?: string) {
  if (!can(actor.role, "contract:review")) throw forbidden();
  const b = confirmSchema.parse(body ?? {});
  const { inq, listing } = await loadInquiryScope(db, actor, inquiryId);
  const cur = await loadSubmission(db, inquiryId);
  if (!cur) throw notFound("제출된 계약 내용이 없습니다.");
  if (cur.status === "CONFIRMED") throw new ApiError(409, "CONTRACT_ALREADY_CONFIRMED", "이미 확인된 계약입니다.", { status: cur.status, contractId: cur.contractId });
  if (cur.status !== "SUBMITTED") throw new ApiError(409, "SUBMISSION_NOT_PENDING", "반려된 계약은 중개사가 다시 제출해야 합니다.", { status: cur.status });
  if (!cur.documentRawAssetId || cur.document?.status === "discarded") throw new ApiError(409, "DOCUMENT_REQUIRED", "계약서 사본이 없어 확인할 수 없습니다.");
  const curValues = valuesOf(cur);
  validateSubmissionValues(curValues);
  const now = new Date();
  const feeInputs: ContractFeeInputs = await buildFeeInputs(db, curValues, listing, now);
  const out = await db.$transaction(
    async (tx) => {
      const existing = await tx.contract.findUnique({ where: { currentForInquiryId: inquiryId }, include: { submission: { select: { id: true, status: true } } } });
      const warnings: string[] = [];
      if (existing) {
        if (existing.submission?.status === "CONFIRMED")
          throw new ApiError(409, "CONTRACT_ALREADY_CONFIRMED", "이 문의에는 이미 확인된 계약이 있습니다.", { contractId: existing.id });
        const paidOut = await tx.feeSplit.count({ where: { payoutId: { not: null }, fee: { contractId: existing.id } } });
        if (paidOut > 0) throw new ApiError(409, "PAYOUT_LOCKED", "기존 계약의 정산 몫이 이미 지급되어 새 계약으로 대체할 수 없습니다.", { contractId: existing.id, paidShares: paidOut });
        await tx.contract.update({ where: { id: existing.id }, data: { currentForInquiryId: null, supersededAt: now } });
        if (existing.override) warnings.push("LEGACY_OVERRIDE_NOT_CARRIED");
      }
      const amounts = { dealKind: cur.dealKind, contractAmount: cur.salePrice, deposit: cur.deposit, monthlyRent: cur.monthlyRent, annualRent: cur.annualRent };
      const r = await createContract(tx, { inquiryId, ...amounts, feeInputs, at: now, supersedesId: existing?.id }, actor);
      const contractId = r.contract.id;
      warnings.push(...r.warnings);
      // settlement engine: fees per paying side + shares (422 AGREED_RATE_* rolls the confirm back)
      warnings.push(...(await persistContractSettlement(tx, contractId, actor)).warnings);
      if (existing)
        await writeAudit(tx, {
          actor, action: "contract.supersede.fromSubmission", targetType: "contract", targetId: existing.id,
          before: { dealKind: existing.dealKind, contractAmount: existing.contractAmount, deposit: existing.deposit, monthlyRent: existing.monthlyRent, feeRuleVersionId: existing.feeRuleVersionId },
          after: { supersededBy: contractId, supersededAt: now, ...amounts, feeRuleVersionId: r.contract.feeRuleVersionId }, ip,
        });
      const u = await tx.contractSubmission.updateMany({
        where: { id: cur.id, status: "SUBMITTED", updatedAt: cur.updatedAt },
        data: { status: "CONFIRMED", reviewedBy: actor.id, reviewedAt: now, rejectReason: null, contractId },
      });
      if (u.count !== 1) throw new ApiError(409, "STATUS_CHANGED", "중개사가 내용을 바꿨습니다. 새로고침 후 다시 확인하세요.");
      const toContracted = inq.status === "NEW" || inq.status === "CONTACTED";
      await tx.inquiry.update({
        where: { id: inquiryId },
        data: {
          contractedAt: cur.contractDate, paidAt: cur.paymentCompletedAt, deposit: cur.deposit, monthlyRent: cur.monthlyRent, contractAmount: cur.salePrice,
          officeId: listing.officeId, ...(toContracted ? { status: "CONTRACTED" } : {}),
        },
      });
      if (toContracted) await tx.inquiryStatusHistory.create({ data: { inquiryId, from: inq.status, to: "CONTRACTED", changedBy: actor.id, note: "계약 내용 확인" } });
      await writeAudit(tx, { actor, action: "contract.submission.confirm", targetType: "contract_submission", targetId: cur.id, before: { status: cur.status }, after: { status: "CONFIRMED", contractId, supersedes: existing?.id ?? null, payees: r.contract.payeeSnapshot, note: b.note ?? null, warnings }, ip });
      return { contractId, warnings };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
  const c = await db.contract.findUniqueOrThrow({ where: { id: out.contractId }, include: { feeRuleVersion: { select: { version: true } } } });
  const sub = (await loadSubmission(db, inquiryId))!;
  return {
    submission: serializeSubmission(sub),
    contract: serializeContract(c),
    settlement: await contractSettlement(db, out.contractId, sub.paymentCompletedAt),
    warnings: out.warnings,
  };
}

/** POST …/reject {reason} — ADMIN. Broker can then edit and re-submit. */
export async function rejectContractSubmission(db: Db, actor: Actor, inquiryId: string, body: unknown, ip?: string) {
  if (!can(actor.role, "contract:review")) throw forbidden();
  const b = rejectSchema.parse(body);
  const { listing } = await loadInquiryScope(db, actor, inquiryId);
  const cur = await loadSubmission(db, inquiryId);
  if (!cur) throw notFound("제출된 계약 내용이 없습니다.");
  if (cur.status !== "SUBMITTED") throw new ApiError(409, "SUBMISSION_NOT_PENDING", "검토 대기 중인 계약만 반려할 수 있습니다.", { status: cur.status });
  await db.$transaction(async (tx) => {
    const u = await tx.contractSubmission.updateMany({
      where: { id: cur.id, status: "SUBMITTED", updatedAt: cur.updatedAt },
      data: { status: "REJECTED", rejectReason: b.reason, reviewedBy: actor.id, reviewedAt: new Date() },
    });
    if (u.count !== 1) throw new ApiError(409, "STATUS_CHANGED", "다른 사용자가 먼저 처리했습니다. 새로고침 후 다시 시도하세요.");
    await writeAudit(tx, { actor, action: "contract.submission.reject", targetType: "contract_submission", targetId: cur.id, before: { status: cur.status }, after: { status: "REJECTED", reason: b.reason }, ip });
    await notifyContractRejected(tx, { inquiryId, submissionId: cur.id, listingNo: listing.listingNo, officeId: cur.officeId, submittedBy: cur.submittedBy, reason: b.reason, at: new Date() });
  });
  return serializeSubmission((await loadSubmission(db, inquiryId))!);
}
