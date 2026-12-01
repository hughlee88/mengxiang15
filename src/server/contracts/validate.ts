/**
 * 계약 내용 제출 (contract submission) input schemas + cross-field rules. Pure (no DB).
 * Money: integer won (number or digit string → bigint). Dates: YYYY-MM-DD. paymentCompletedAt: ISO datetime.
 */
import { z } from "zod";
import { ApiError } from "../errors";
import { zWon } from "../settlement/schemas";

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
  } else {
    if (v.salePrice === null) missing.push("salePrice");
    if (v.monthlyRent !== null) throw new ApiError(400, "MONTHLY_RENT_NOT_ALLOWED", "매매 계약에는 월세를 입력하지 않습니다.");
  }
  if (missing.length) throw new ApiError(400, "CONTRACT_FIELDS_REQUIRED", "필수 계약 항목이 비어 있습니다.", { missing });
  if (v.leaseStart && v.leaseEnd && v.leaseEnd.getTime() <= v.leaseStart.getTime())
    throw new ApiError(400, "LEASE_PERIOD_INVALID", "임대 종료일은 시작일보다 늦어야 합니다.");
  if (v.paymentCompletedAt && v.paymentCompletedAt.getTime() > now.getTime() + PAYMENT_FUTURE_TOLERANCE_MS)
    throw new ApiError(400, "PAYMENT_IN_FUTURE", "대금 집행 완료 시각은 미래일 수 없습니다.");
}
