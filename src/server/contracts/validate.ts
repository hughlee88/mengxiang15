/**
 * 계약 내용 제출 (contract submission) input schemas + cross-field rules. Pure (no DB).
 * Money: integer won (number or digit string → bigint). Dates: YYYY-MM-DD. paymentCompletedAt: ISO datetime.
 */
import { z } from "zod";
import { ApiError } from "../errors";
import { zBp, zWon } from "../settlement/schemas";
import { PAYER_SIDES } from "../settlement/validate";

const zDate = z.iso.date();
const zWonNullable = z.union([zWon, z.null()]);
/** a payment completion time may not lie in the future (clock-skew tolerance, technical) */
export const PAYMENT_FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

const fields = {
  dealKind: z.enum(["LEASE", "SALE"]),
  contractDate: zDate,
  deposit: zWonNullable.optional(),
  monthlyRent: zWonNullable.optional(),
  salePrice: zWonNullable.optional(),
  leaseStart: zDate.nullable().optional(),
  leaseEnd: zDate.nullable().optional(),
  paymentCompletedAt: z.iso.datetime({ offset: true }).nullable().optional(),
  documentRawAssetId: z.string().trim().min(1).max(40).nullable().optional(),
  note: z.string().max(1000).optional(),
  /** 연세 (원/년) — instead of monthlyRent */
  annualRent: zWonNullable.optional(),
  /** officetel: broker confirms 전용 85㎡ 이하 + 입식부엌·화장실·목욕시설 (required for officetel listings) */
  officetelQualified: z.boolean().nullable().optional(),
  /** agreed rate per paying side (bp, ≤ bracket maximum); required for 협의(이내) brackets */
  agreedRateBp: z.partialRecord(z.enum(["TENANT", "LANDLORD", "BUYER", "SELLER"]), zBp).nullable().optional(),
  /** which side(s) pay the fee (default BOTH) */
  feeCollectedFrom: z.enum(["TENANT", "LANDLORD", "BUYER", "SELLER", "BOTH"]).optional(),
  /** the broker charges VAT on top of the fee (display only) */
  brokerVatIncluded: z.boolean().optional(),
  /** 광고료 (부가세 별도, 원) the broker pays the platform — required to submit (owner decision 2026-12-12) */
  adFeeAmount: zWonNullable.optional(),
};

export const submissionCreateSchema = z.object(fields).strict();
export const submissionPatchSchema = z
  .object(fields)
  .partial()
  .strict()
  .refine((o) => Object.keys(o).length > 0, "변경할 항목이 없습니다");
/** ADMIN after confirmation: only the payment completion time may still be recorded (with a reason). */
export const submissionAdminPatchSchema = z
  .object({ paymentCompletedAt: z.iso.datetime({ offset: true }).nullable(), reason: z.string().trim().min(1).max(300) })
  .strict();
export const rejectSchema = z.object({ reason: z.string().trim().min(1, "반려 사유를 입력하세요.").max(500) }).strict();
export const confirmSchema = z.object({ note: z.string().max(500).optional() }).strict();

export interface SubmissionValues {
  dealKind: "LEASE" | "SALE";
  contractDate: Date;
  deposit: bigint | null;
  monthlyRent: bigint | null;
  salePrice: bigint | null;
  leaseStart: Date | null;
  leaseEnd: Date | null;
  paymentCompletedAt: Date | null;
  documentRawAssetId: string | null;
  note: string;
  annualRent: bigint | null;
  officetelQualified: boolean | null;
  agreedRateBp: Partial<Record<"TENANT" | "LANDLORD" | "BUYER" | "SELLER", number>>;
  feeCollectedFrom: "TENANT" | "LANDLORD" | "BUYER" | "SELLER" | "BOTH";
  brokerVatIncluded: boolean;
  /** 광고료 excl. VAT; null only on legacy submissions (and in a live preview before it is typed) */
  adFeeAmount: bigint | null;
}

export const toDate = (s: string) => new Date(`${s}T00:00:00.000Z`);

/** LEASE: deposit + lease period required (monthlyRent 0/null = 전세); SALE: sale price required. */
export function validateSubmissionValues(v: SubmissionValues, now = new Date()) {
  const missing: string[] = [];
  if (v.dealKind === "LEASE") {
    if (v.deposit === null) missing.push("deposit");
    if (!v.leaseStart) missing.push("leaseStart");
    if (!v.leaseEnd) missing.push("leaseEnd");
    if (v.salePrice !== null) throw new ApiError(400, "SALE_PRICE_NOT_ALLOWED", "임대차 계약에는 매매가를 입력하지 않습니다.");
    if (v.monthlyRent !== null && v.annualRent !== null) throw new ApiError(400, "RENT_BOTH_GIVEN", "월세와 연세 중 하나만 입력하세요.");
  } else {
    if (v.salePrice === null) missing.push("salePrice");
    if (v.monthlyRent !== null) throw new ApiError(400, "MONTHLY_RENT_NOT_ALLOWED", "매매 계약에는 월세를 입력하지 않습니다.");
    if (v.annualRent !== null) throw new ApiError(400, "ANNUAL_RENT_NOT_ALLOWED", "매매 계약에는 연세를 입력하지 않습니다.");
  }
  if (v.feeCollectedFrom !== "BOTH" && !PAYER_SIDES[v.dealKind].includes(v.feeCollectedFrom))
    throw new ApiError(400, "FEE_COLLECTED_FROM_INVALID", "수수료를 내는 쪽이 거래 종류와 맞지 않습니다.", { dealKind: v.dealKind, feeCollectedFrom: v.feeCollectedFrom });
  if (missing.length) throw new ApiError(400, "CONTRACT_FIELDS_REQUIRED", "필수 계약 항목이 비어 있습니다.", { missing });
  if (v.leaseStart && v.leaseEnd && v.leaseEnd.getTime() <= v.leaseStart.getTime())
    throw new ApiError(400, "LEASE_PERIOD_INVALID", "임대 종료일은 시작일보다 늦어야 합니다.");
  if (v.paymentCompletedAt && v.paymentCompletedAt.getTime() > now.getTime() + PAYMENT_FUTURE_TOLERANCE_MS)
    throw new ApiError(400, "PAYMENT_IN_FUTURE", "대금 집행 완료 시각은 미래일 수 없습니다.");
}

/** 광고료 is required to submit / confirm (owner decision 2026-12-12): 400 CONTRACT_FIELDS_REQUIRED [adFeeAmount] / AD_FEE_INVALID. */
export function assertAdFee(v: Pick<SubmissionValues, "adFeeAmount">) {
  if (v.adFeeAmount === null) throw new ApiError(400, "CONTRACT_FIELDS_REQUIRED", "광고료(부가세 별도)를 입력하세요.", { missing: ["adFeeAmount"] });
  if (v.adFeeAmount <= BigInt(0)) throw new ApiError(400, "AD_FEE_INVALID", "광고료는 1원 이상이어야 합니다.");
}
