/**
 * Request body schemas for the revenue-split admin API. Money: safe integer number or digit string → bigint.
 * Ratios: integer basis points (1/10000).
 */
import { z } from "zod";
import { BP_SCALE, moneyFromApi } from "@/lib/money";
import { AccountKind, FeeDealKind, FeePropertyClass, FeeSide, FeeSplitMode, PartyResolver, RoundingMode, UnresolvedShareTo } from "../db/generated/enums";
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
    /** commerce: VAT charged on top of this party's fee */
    vatOnFee: z.boolean().optional(),
  })
  .strict();

/** code and resolver are immutable (history refers to them). */
export const partyTypePatchSchema = z
  .object({ nameKo: z.string().trim().min(1).max(40).optional(), active: z.boolean().optional(), sort: z.number().int().min(0).max(100000).optional(), vatOnFee: z.boolean().optional() })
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
    negotiable: z.boolean().optional().default(false),
    note: z.string().trim().max(300).nullish().transform((s) => s || null),
  })
  .strict();

const rentFormulaSchema = z
  .object({
    monthlyMultiplier: z.number().int().min(1).max(100000),
    fallbackMultiplier: z.number().int().min(1).max(100000),
    fallbackThreshold: zWon,
    annualRentDivisor: z.number().int().min(1).max(1000).optional(),
  })
  .strict();
const roundingSchema = z.object({ mode: z.enum(values(RoundingMode)), unit: z.number().int().min(1).max(1000000) }).strict();
const zAreaM2 = z.number().int().min(1).max(100000).nullable();
const zNote = z.string().trim().max(500).nullable().transform((s) => s || null);

const splitRuleSchema = z
  .object({ dealKind: z.enum(values(FeeDealKind)), payerSide: z.enum(values(FeeSide)), partyTypeId: zId, ratioBp: zBp })
  .strict();

export const feeRuleContentSchema = z
  .object({
    brackets: z.array(bracketSchema).max(200),
    rentFormula: rentFormulaSchema,
    splits: z.array(splitRuleSchema).max(200),
    rounding: roundingSchema,
    remainderPartyTypeId: zId,
    unresolvedShareTo: z.enum(values(UnresolvedShareTo)).optional(),
    officetelMaxAreaM2: zAreaM2.optional(),
    note: zNote.optional(),
  })
  .strict() satisfies z.ZodType<FeeRuleContent, unknown>;

/** `draft: true` → saved as DRAFT (not in force; activate later via POST /api/admin/fee-rules/:version/activate) */
export const feeRuleCreateSchema = feeRuleContentSchema.extend({ reason: zReason, effectiveFrom: zEffectiveFrom, draft: z.boolean().optional() }).strict();

/** POST /api/admin/fee-rules/:version/activate — DRAFT → ACTIVE */
export const feeRuleActivateSchema = z.object({ reason: zReason, effectiveFrom: zEffectiveFrom }).strict();

/**
 * POST /api/admin/fee-rules/derive — copy a version (default: the one in force) and change only what is given.
 * Groups are replaced as a whole: `splitGroups[i].rows = []` removes that (dealKind, payerSide) group;
 * `bracketGroups[i].rows` replaces all brackets of (propertyClass, dealKind).
 */
export const feeRuleDeriveSchema = z
  .object({
    from: z.number().int().min(1).optional(),
    reason: zReason,
    effectiveFrom: zEffectiveFrom,
    draft: z.boolean().optional(),
    changes: z
      .object({
        splitGroups: z
          .array(
            z.object({ dealKind: z.enum(values(FeeDealKind)), payerSide: z.enum(values(FeeSide)), rows: z.array(z.object({ partyTypeId: zId, ratioBp: zBp }).strict()).max(50) }).strict(),
          )
          .max(10)
          .optional(),
        bracketGroups: z
          .array(
            z
              .object({
                propertyClass: z.enum(values(FeePropertyClass)),
                dealKind: z.enum(values(FeeDealKind)),
                rows: z.array(z.object({ minAmount: zWon, maxAmount: zWonNullable, rateBp: zBp, capAmount: zWonNullable, negotiable: z.boolean().optional().default(false), note: z.string().trim().max(300).nullish().transform((s) => s || null) }).strict()).max(50),
              })
              .strict(),
          )
          .max(10)
          .optional(),
        rentFormula: rentFormulaSchema.partial().optional(),
        rounding: roundingSchema.optional(),
        remainderPartyTypeId: zId.optional(),
        unresolvedShareTo: z.enum(values(UnresolvedShareTo)).optional(),
        officetelMaxAreaM2: zAreaM2.optional(),
        note: zNote.optional(),
      })
      .strict()
      .refine((o) => Object.keys(o).length > 0, "변경할 항목이 없습니다"),
  })
  .strict();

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
    appliedFeeRuleVersion: z.number().int().min(1).nullish(),
  })
  .strict()
  .transform(
    (o): ContractOverride => ({
      splits: o.splits.map((s) => ({ ...s, accountKind: s.accountKind ?? null, accountId: s.accountId ?? null })),
      feeAmounts: (o.feeAmounts ?? {}) as ContractOverride["feeAmounts"],
      appliedFeeRuleVersion: o.appliedFeeRuleVersion ?? null,
    }),
  );

/** POST /api/admin/settlement/contracts/:id/override — override null clears it; reason always required */
export const contractOverrideBodySchema = z.object({ override: z.unknown().nullable(), reason: zReason }).strict();
export const reasonBodySchema = z.object({ reason: zReason }).strict();
