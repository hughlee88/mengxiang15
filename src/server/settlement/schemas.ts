/**
 * Request body schemas for the revenue-split admin API. Money: safe integer number or digit string → bigint.
 * Ratios: integer basis points (1/10000).
 */
import { z } from "zod";
import { BP_SCALE, moneyFromApi } from "@/lib/money";
import { AccountKind, FeeDealKind, FeePropertyClass, FeeSide, FeeSplitMode, PartyResolver, RoundingMode } from "../db/generated/enums";
import type { ContractOverride, FeeRuleContent, ProductSplitRowInput } from "./validate";

const values = <T extends Record<string, string>>(o: T) => Object.values(o) as [T[keyof T], ...T[keyof T][]];

export const zWon = z.union([z.number(), z.string()]).transform((v, ctx) => {
  try {
    return moneyFromApi(v) as bigint;
  } catch (e) {
    ctx.addIssue({ code: "custom", message: (e as Error).message });
    return z.NEVER;
  }
});
const zWonNullable = z.union([zWon, z.null()]);
export const zBp = z.number().int().min(0).max(BP_SCALE);
const zId = z.string().trim().min(1).max(40);
const zReason = z.string().trim().min(1).max(300);
const zEffectiveFrom = z.iso.datetime({ offset: true }).optional();

// ── party types ──
export const partyTypeCreateSchema = z
  .object({
    code: z.string().trim().regex(/^[A-Z][A-Z0-9_]{1,39}$/, "영문 대문자·숫자·_ (2~40자)"),
    nameKo: z.string().trim().min(1).max(40),
    resolver: z.enum(values(PartyResolver)),
    sort: z.number().int().min(0).max(100000).optional(),
    active: z.boolean().optional(),
  })
  .strict();

/** code and resolver are immutable (history refers to them). */
export const partyTypePatchSchema = z
  .object({ nameKo: z.string().trim().min(1).max(40).optional(), active: z.boolean().optional(), sort: z.number().int().min(0).max(100000).optional() })
  .strict()
  .refine((o) => Object.keys(o).length > 0, "변경할 항목이 없습니다");

// ── fee rule versions ──
const bracketSchema = z
  .object({
    propertyClass: z.enum(values(FeePropertyClass)),
    dealKind: z.enum(values(FeeDealKind)),
    minAmount: zWon,
    maxAmount: zWonNullable,
    rateBp: zBp,
    capAmount: zWonNullable,
    note: z.string().trim().max(300).nullish().transform((s) => s || null),
  })
  .strict();

const splitRuleSchema = z
  .object({ dealKind: z.enum(values(FeeDealKind)), payerSide: z.enum(values(FeeSide)), partyTypeId: zId, ratioBp: zBp })
  .strict();

export const feeRuleContentSchema = z
  .object({
    brackets: z.array(bracketSchema).max(200),
    rentFormula: z.object({ monthlyMultiplier: z.number().int().min(1).max(100000), fallbackMultiplier: z.number().int().min(1).max(100000), fallbackThreshold: zWon }).strict(),
    splits: z.array(splitRuleSchema).max(200),
    incentive: z.object({ consultAmount: zWon, minGuaranteeAmount: zWon, payConsultOnlyCases: z.boolean(), partyTypeId: zId }).strict(),
    rounding: z.object({ mode: z.enum(values(RoundingMode)), unit: z.number().int().min(1).max(1000000) }).strict(),
    remainderPartyTypeId: zId,
  })
  .strict() satisfies z.ZodType<FeeRuleContent, unknown>;

export const feeRuleCreateSchema = feeRuleContentSchema.extend({ reason: zReason, effectiveFrom: zEffectiveFrom }).strict();

// ── commerce split rows (products & templates) ──
const rowBase = { partyTypeId: zId, accountKind: z.enum(values(AccountKind)).nullish(), accountId: zId.nullish() };
export const productSplitRowSchema = z
  .discriminatedUnion("mode", [
    z.object({ ...rowBase, mode: z.literal(FeeSplitMode.PCT), valueBp: zBp }).strict(),
    z.object({ ...rowBase, mode: z.literal(FeeSplitMode.FIXED), amountWon: zWon }).strict(),
  ])
  .transform(
    (r): ProductSplitRowInput => ({
      partyTypeId: r.partyTypeId,
      accountKind: r.accountKind ?? null,
      accountId: r.accountId ?? null,
      mode: r.mode,
      valueBp: r.mode === FeeSplitMode.PCT ? r.valueBp : null,
      amountWon: r.mode === FeeSplitMode.FIXED ? r.amountWon : null,
    }),
  );

export const productSplitPutSchema = z.object({ rows: z.array(productSplitRowSchema).max(50), reason: zReason, effectiveFrom: zEffectiveFrom }).strict();

// ── contract override ──
export const contractOverrideSchema = z
  .object({
    splits: z
      .array(z.object({ payerSide: z.enum(values(FeeSide)), partyTypeId: zId, accountKind: z.enum(values(AccountKind)).nullish(), accountId: zId.nullish(), ratioBp: zBp }).strict())
      .max(50),
    feeAmounts: z.partialRecord(z.enum(values(FeeSide)), zWon).optional(),
  })
  .strict()
  .transform(
    (o): ContractOverride => ({
      splits: o.splits.map((s) => ({ ...s, accountKind: s.accountKind ?? null, accountId: s.accountId ?? null })),
      feeAmounts: (o.feeAmounts ?? {}) as ContractOverride["feeAmounts"],
    }),
  );
