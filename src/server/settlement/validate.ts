/**
 * Pure validators for revenue-split rules (HANDOFF 3.6). No DB access: callers pass the party type list.
 * Errors are ApiError(400, CODE, message, details). Codes are listed in VALIDATION_CODES.
 */
import { BP_SCALE, BP_SCALE_BIG } from "@/lib/money";
import { ApiError } from "../errors";
import { FeeDealKind, FeeSide, PartyResolver, type AccountKind, type FeePropertyClass, type FeeSplitMode, type RoundingMode, type UnresolvedShareTo } from "../db/generated/enums";
import { RESOLVER_ACCOUNT_KIND } from "./accounts";

export const VALIDATION_CODES = [
  "PARTY_TYPE_UNKNOWN",
  "PARTY_TYPE_INACTIVE",
  "SPLIT_PARTY_NOT_ALLOWED",
  "SPLIT_SIDE_INVALID",
  "SPLIT_DUPLICATE_PARTY",
  "SPLIT_SUM_INVALID",
  "BRACKET_INVALID",
  "BRACKET_OVERLAP",
  "SUPPLIER_ROW_NOT_ALLOWED",
  "ACCOUNT_REQUIRED",
  "ACCOUNT_NOT_ALLOWED",
  "ACCOUNT_KIND_MISMATCH",
  "DUPLICATE_PARTY_ROW",
  "FEE_SPLIT_EXCEEDS",
  "EFFECTIVE_FROM_IN_PAST",
  "ACCOUNT_NOT_FOUND",
] as const;

/** Warning codes (never errors): returned next to data so the operator can review. */
export const FEE_SPLIT_EXCEEDS_PRICE = "FEE_SPLIT_EXCEEDS_PRICE";
export const TEMPLATE_FIXED_EXCEEDS_PRICE = "TEMPLATE_FIXED_EXCEEDS_PRICE";
/** contract override: manual fee of a side above the statutory maximum (rate sheet max rate / cap) — `${code}:${side}` */
export const OVERRIDE_FEE_ABOVE_MAX = "OVERRIDE_FEE_ABOVE_MAX";

/**
 * Clock-skew tolerance for `effectiveFrom` of new rule versions (technical, not a business value): a version may
 * start at most this long before "now". Anything earlier would retroactively change already-computed settlements.
 */
export const EFFECTIVE_FROM_PAST_TOLERANCE_MS = 5 * 60 * 1000;

/** W3: new fee rule versions / templates / product splits cannot be backdated. Throws 400 EFFECTIVE_FROM_IN_PAST. */
export function assertEffectiveFromNotPast(effectiveFrom: Date | null | undefined, now: Date = new Date()) {
  if (!effectiveFrom) return;
  if (Number.isNaN(effectiveFrom.getTime())) throw new ApiError(400, "EFFECTIVE_FROM_IN_PAST", "적용 시작일이 올바르지 않습니다.");
  if (effectiveFrom.getTime() < now.getTime() - EFFECTIVE_FROM_PAST_TOLERANCE_MS) {
    throw new ApiError(400, "EFFECTIVE_FROM_IN_PAST", "적용 시작일은 과거로 지정할 수 없습니다(소급 적용 불가).", {
      effectiveFrom: effectiveFrom.toISOString(),
      earliestAllowed: new Date(now.getTime() - EFFECTIVE_FROM_PAST_TOLERANCE_MS).toISOString(),
    });
  }
}

export interface PartyTypeInfo {
  id: string;
  code: string;
  nameKo: string;
  active: boolean;
  resolver: PartyResolver;
}

export type PartyTypeMap = ReadonlyMap<string, PartyTypeInfo>;

export function partyTypeMap(list: readonly PartyTypeInfo[]): PartyTypeMap {
  return new Map(list.map((p) => [p.id, p]));
}

/** Which payer sides exist for each deal kind (structure of the 배분 규칙표, not a business value). */
export const PAYER_SIDES: Record<FeeDealKind, readonly FeeSide[]> = {
  [FeeDealKind.LEASE]: [FeeSide.TENANT, FeeSide.LANDLORD],
  [FeeDealKind.SALE]: [FeeSide.BUYER, FeeSide.SELLER],
};

// ───────────────────────────── shared ─────────────────────────────

function assertPartiesUsable(ids: readonly string[], parties: PartyTypeMap) {
  const unknown = [...new Set(ids.filter((id) => !parties.has(id)))];
  if (unknown.length) throw new ApiError(400, "PARTY_TYPE_UNKNOWN", "존재하지 않는 당사자 유형입니다.", { partyTypeIds: unknown });
  const inactive = [...new Set(ids.filter((id) => !parties.get(id)!.active))];
  if (inactive.length) throw new ApiError(400, "PARTY_TYPE_INACTIVE", "비활성화된 당사자 유형은 새 규칙에 쓸 수 없습니다.", { partyTypeIds: inactive });
}

// ───────────────────────────── real estate: fee rule version ─────────────────────────────

export interface BracketInput {
  propertyClass: FeePropertyClass;
  dealKind: FeeDealKind;
  minAmount: bigint;
  maxAmount: bigint | null;
  rateBp: number;
  capAmount: bigint | null;
  /** 협의(이내): rateBp is a maximum; contracts must carry an agreed rate ≤ rateBp */
  negotiable?: boolean;
  note: string | null;
}

export interface SplitRuleInput {
  dealKind: FeeDealKind;
  payerSide: FeeSide;
  partyTypeId: string;
  ratioBp: number;
}

export interface FeeRuleContent {
  brackets: BracketInput[];
  /** annualRentDivisor: 연세 → 월세 (omitted → DB default of the column) */
  rentFormula: { monthlyMultiplier: number; fallbackMultiplier: number; fallbackThreshold: bigint; annualRentDivisor?: number };
  splits: SplitRuleInput[];
  rounding: { mode: RoundingMode; unit: number };
  remainderPartyTypeId: string;
  /** default suggestion of a contract's officetelQualified (전용면적 ㎡ 이하); null = none */
  officetelMaxAreaM2?: number | null;
  note?: string | null;
  /** share of a party type without a resolvable payee: remainder party (default) or HOLD (UNRESOLVED) */
  unresolvedShareTo?: UnresolvedShareTo;
}

export interface SplitGroupSum {
  dealKind: FeeDealKind;
  payerSide: FeeSide;
  sumBp: number;
  expectedBp: number;
}

/** Sum per (dealKind, payerSide). Only groups with at least one row are returned. */
export function splitGroupSums(splits: readonly Pick<SplitRuleInput, "dealKind" | "payerSide" | "ratioBp">[]): SplitGroupSum[] {
  const m = new Map<string, SplitGroupSum>();
  for (const s of splits) {
    const k = `${s.dealKind}/${s.payerSide}`;
    const g = m.get(k) ?? { dealKind: s.dealKind, payerSide: s.payerSide, sumBp: 0, expectedBp: BP_SCALE };
    g.sumBp += s.ratioBp;
    m.set(k, g);
  }
  return [...m.values()];
}

/** Every non-empty (dealKind, payerSide) group must sum to exactly 10000bp; empty groups are allowed. */
export function validateSplitRules(splits: readonly SplitRuleInput[], parties: PartyTypeMap) {
  assertPartiesUsable(splits.map((s) => s.partyTypeId), parties);
  const notAllowed = splits.filter((s) => RESOLVER_ACCOUNT_KIND[parties.get(s.partyTypeId)!.resolver] === "BY_PRODUCT");
  if (notAllowed.length) {
    throw new ApiError(400, "SPLIT_PARTY_NOT_ALLOWED", "상품 공급자 유형은 부동산 배분 규칙에 쓸 수 없습니다.", { partyTypeIds: notAllowed.map((s) => s.partyTypeId) });
  }
  const badSide = splits.filter((s) => !PAYER_SIDES[s.dealKind]?.includes(s.payerSide));
  if (badSide.length) {
    throw new ApiError(400, "SPLIT_SIDE_INVALID", "거래 종류와 수수료 부담 측이 맞지 않습니다.", { rows: badSide.map((s) => ({ dealKind: s.dealKind, payerSide: s.payerSide })) });
  }
  const seen = new Set<string>();
  const dups: SplitRuleInput[] = [];
  for (const s of splits) {
    const k = `${s.dealKind}/${s.payerSide}/${s.partyTypeId}`;
    if (seen.has(k)) dups.push(s);
    seen.add(k);
  }
  if (dups.length) {
    throw new ApiError(400, "SPLIT_DUPLICATE_PARTY", "같은 행에 같은 당사자 유형이 두 번 있습니다.", { rows: dups.map((s) => ({ dealKind: s.dealKind, payerSide: s.payerSide, partyTypeId: s.partyTypeId })) });
  }
  const bad = splitGroupSums(splits).filter((g) => g.sumBp !== g.expectedBp);
  if (bad.length) throw new ApiError(400, "SPLIT_SUM_INVALID", "배분 비율 합계는 100%여야 합니다.", { groups: bad });
}

/** Brackets: max > min, and no overlapping ranges inside the same (propertyClass, dealKind). */
export function validateBrackets(brackets: readonly BracketInput[]) {
  const invalid = brackets.filter((b) => b.minAmount < BigInt(0) || (b.maxAmount !== null && b.maxAmount <= b.minAmount));
  if (invalid.length) {
    throw new ApiError(400, "BRACKET_INVALID", "구간의 상한은 하한보다 커야 합니다.", { rows: invalid.map((b) => ({ propertyClass: b.propertyClass, dealKind: b.dealKind, minAmount: b.minAmount.toString(), maxAmount: b.maxAmount?.toString() ?? null })) });
  }
  const groups = new Map<string, BracketInput[]>();
  for (const b of brackets) {
    const k = `${b.propertyClass}/${b.dealKind}`;
    groups.set(k, [...(groups.get(k) ?? []), b]);
  }
  for (const [k, list] of groups) {
    const sorted = [...list].sort((a, b) => (a.minAmount < b.minAmount ? -1 : a.minAmount > b.minAmount ? 1 : 0));
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1]!;
      if (prev.maxAmount === null || prev.maxAmount > sorted[i]!.minAmount) {
        throw new ApiError(400, "BRACKET_OVERLAP", "요율 구간이 겹칩니다.", { group: k, minAmount: sorted[i]!.minAmount.toString() });
      }
    }
  }
}

/**
 * SALE (매매) rules are optional until the operator enters them. Returns which sale payer sides have no rows.
 * Settlement of a sale contract must show '규칙 미설정' while `configured` is false (or use a contract override).
 */
export function checkSaleRulesConfigured(version: { splits?: readonly Pick<SplitRuleInput, "dealKind" | "payerSide">[]; splitRules?: readonly Pick<SplitRuleInput, "dealKind" | "payerSide">[] }) {
  const rows = version.splits ?? version.splitRules ?? [];
  const missingSides = PAYER_SIDES[FeeDealKind.SALE].filter((side) => !rows.some((r) => r.dealKind === FeeDealKind.SALE && r.payerSide === side));
  return { configured: missingSides.length === 0, missingSides };
}

/** Warnings for a (valid) version: rule groups that are empty. */
export function feeRuleWarnings(splits: readonly Pick<SplitRuleInput, "dealKind" | "payerSide">[]): string[] {
  const w: string[] = [];
  for (const dealKind of Object.keys(PAYER_SIDES) as FeeDealKind[]) {
    const missing = PAYER_SIDES[dealKind].some((side) => !splits.some((r) => r.dealKind === dealKind && r.payerSide === side));
    if (missing) w.push(`${dealKind}_RULES_MISSING`);
  }
  return w;
}

/** Full validation of a new fee rule version. Returns warnings (e.g. SALE_RULES_MISSING) or throws ApiError(400). */
export function validateFeeRuleContent(c: FeeRuleContent, parties: PartyTypeMap): { warnings: string[] } {
  assertPartiesUsable([c.remainderPartyTypeId], parties);
  validateSplitRules(c.splits, parties);
  validateBrackets(c.brackets);
  return { warnings: feeRuleWarnings(c.splits) };
}

// ───────────────────────────── commerce: product / template split rows ─────────────────────────────

export interface ProductSplitRowInput {
  partyTypeId: string;
  accountKind: AccountKind | null;
  accountId: string | null;
  mode: FeeSplitMode;
  valueBp: number | null;
  amountWon: bigint | null;
}

export type ProductSplitRowResolved = ProductSplitRowInput;

export interface SupplierRemainder {
  /** 10000bp − Σ PCT */
  pctBp: number;
  /** Σ FIXED (원) deducted from the supplier */
  fixedTotal: bigint;
  /** supplier amount at `price` (원, VAT on fees not included) — null when no price (templates, ads); clamped to ≥ 0 */
  amountAtPrice: bigint | null;
  /** true when Σ(PCT applied to price) + Σ FIXED > price (only possible for stored rows after a price change) */
  exceedsPrice: boolean;
}

/**
 * Supplier remainder of already-structured rows at `price`. NEVER throws: used on read paths and by
 * `checkProductFeeSplitAgainstPrice`. Write paths use `validateProductSplitRows`, which rejects what this flags.
 */
export function computeSupplierRemainder(rows: readonly Pick<ProductSplitRowInput, "mode" | "valueBp" | "amountWon">[], price: bigint | null): SupplierRemainder {
  let pctTotalBp = 0;
  let fixedTotal = BigInt(0);
  for (const r of rows) {
    if (r.mode === "PCT") pctTotalBp += r.valueBp ?? 0;
    else fixedTotal += r.amountWon ?? BigInt(0);
  }
  const pctBp = Math.max(0, BP_SCALE - pctTotalBp);
  if (price === null) return { pctBp, fixedTotal, amountAtPrice: null, exceedsPrice: false };
  // exact integer comparison: Σpct × price / 10000 + Σfixed ≤ price  ⇔  Σpct × price + Σfixed × 10000 ≤ price × 10000
  const exceedsPrice = BigInt(pctTotalBp) * price + fixedTotal * BP_SCALE_BIG > price * BP_SCALE_BIG;
  const raw = price - (BigInt(pctTotalBp) * price) / BP_SCALE_BIG - fixedTotal;
  return { pctBp, fixedTotal, amountAtPrice: raw < BigInt(0) ? BigInt(0) : raw, exceedsPrice };
}

/**
 * Validates commerce split rows (product or template). The supplier is NOT a row: its share is the remainder.
 * `price` (원) enables the "PCT applied to price + FIXED ≤ price" check; pass null for templates / priceless owners.
 * Returns rows with the derived accountKind and the supplier remainder.
 */
export function validateProductSplitRows(
  rows: readonly ProductSplitRowInput[],
  parties: PartyTypeMap,
  price: bigint | null,
): { rows: ProductSplitRowResolved[]; supplierRemainder: SupplierRemainder } {
  assertPartiesUsable(rows.map((r) => r.partyTypeId), parties);

  const supplierRows = rows.filter((r) => RESOLVER_ACCOUNT_KIND[parties.get(r.partyTypeId)!.resolver] === "BY_PRODUCT");
  if (supplierRows.length) {
    throw new ApiError(400, "SUPPLIER_ROW_NOT_ALLOWED", "판매자(공급자) 몫은 나머지로 자동 계산되므로 행으로 입력하지 않습니다.", { partyTypeIds: supplierRows.map((r) => r.partyTypeId) });
  }

  const resolved: ProductSplitRowResolved[] = rows.map((r, i) => {
    const pt = parties.get(r.partyTypeId)!;
    const fixed = RESOLVER_ACCOUNT_KIND[pt.resolver];
    const hasAccount = !!r.accountId;
    if (fixed === null) {
      if (hasAccount || r.accountKind) throw new ApiError(400, "ACCOUNT_NOT_ALLOWED", "이 당사자 유형에는 대상 계정을 지정하지 않습니다.", { row: i, partyTypeId: r.partyTypeId });
      return { ...r, accountKind: null, accountId: null };
    }
    if (fixed === "EXPLICIT") {
      if (!hasAccount || !r.accountKind) throw new ApiError(400, "ACCOUNT_REQUIRED", "이 당사자 유형은 대상 계정(종류·ID)이 필요합니다.", { row: i, partyTypeId: r.partyTypeId });
      return { ...r };
    }
    // fixed account table (fixed !== "BY_PRODUCT" here — rejected above)
    if (r.accountKind && r.accountKind !== fixed) {
      throw new ApiError(400, "ACCOUNT_KIND_MISMATCH", "대상 계정 종류가 당사자 유형과 맞지 않습니다.", { row: i, partyTypeId: r.partyTypeId, expected: fixed });
    }
    return { ...r, accountKind: hasAccount ? (fixed as AccountKind) : null, accountId: hasAccount ? r.accountId : null };
  });

  const seen = new Set<string>();
  for (const [i, r] of resolved.entries()) {
    const k = `${r.partyTypeId}/${r.accountKind ?? ""}/${r.accountId ?? ""}`;
    if (seen.has(k)) throw new ApiError(400, "DUPLICATE_PARTY_ROW", "같은 당사자·계정 행이 중복되었습니다.", { row: i, partyTypeId: r.partyTypeId });
    seen.add(k);
  }

  const remainder = computeSupplierRemainder(resolved, price);
  const pctTotalBp = resolved.reduce((a, r) => a + (r.mode === "PCT" ? (r.valueBp ?? 0) : 0), 0);
  if (pctTotalBp > BP_SCALE) {
    throw new ApiError(400, "FEE_SPLIT_EXCEEDS", "비율 합계가 100%를 넘습니다.", { pctTotalBp, maxBp: BP_SCALE, fixedTotal: remainder.fixedTotal.toString(), price: price?.toString() ?? null });
  }
  if (remainder.exceedsPrice) {
    throw new ApiError(400, "FEE_SPLIT_EXCEEDS", "배분 합계(비율 적용액 + 정액)가 판매가를 넘습니다.", { pctTotalBp, fixedTotal: remainder.fixedTotal.toString(), price: price!.toString() });
  }
  return { rows: resolved, supplierRemainder: remainder };
}

// ───────────────────────────── contract override ─────────────────────────────

export interface ContractOverrideSplit {
  payerSide: FeeSide;
  partyTypeId: string;
  accountKind: AccountKind | null;
  accountId: string | null;
  ratioBp: number;
}

export interface ContractOverride {
  splits: ContractOverrideSplit[];
  /** optional manual fee amounts per payer side (원, VAT excluded) — e.g. 매매 건별 협의 */
  feeAmounts: Partial<Record<FeeSide, bigint>>;
  /** set by "apply current rules": the fee rule version the split rows were copied from */
  appliedFeeRuleVersion?: number | null;
}

/**
 * Override rows must use the contract's deal kind sides; each non-empty side sums to 10000bp. Payee accounts follow the
 * party type's resolver exactly like commerce rows (validateProductSplitRows):
 *  - resolver without account (PLATFORM) → 400 ACCOUNT_NOT_ALLOWED when an account (kind or id) is given
 *  - MANUAL (explicit) → 400 ACCOUNT_REQUIRED without kind + id
 *  - fixed account table (OFFICE / STORE / USER) → 400 ACCOUNT_KIND_MISMATCH for another kind; a bare id gets the
 *    resolver's kind; no id → resolved from the contract's frozen payees.
 * Account EXISTENCE needs the DB: callers run assertAccountsExist (400 ACCOUNT_NOT_FOUND) on the returned rows.
 * Returns the override with normalized rows.
 */
export function validateContractOverride(o: ContractOverride, dealKind: FeeDealKind, parties: PartyTypeMap, opts: { adFee?: boolean } = {}): ContractOverride {
  if (opts.adFee) {
    // ad-fee contracts (2026-12-12): only the ad fee split / amount can be overridden (the brokerage fee is a reference)
    const badSides = [...new Set([...o.splits.map((s) => s.payerSide), ...(Object.keys(o.feeAmounts) as FeeSide[])].filter((s) => s !== FeeSide.AD_FEE))];
    if (badSides.length) throw new ApiError(400, "SPLIT_SIDE_INVALID", "광고료 계약은 광고료 배분·금액만 예외로 바꿀 수 있습니다 (중개보수는 참고용).", { sides: badSides });
    if (o.feeAmounts.AD_FEE !== undefined && o.feeAmounts.AD_FEE <= BigInt(0)) throw new ApiError(400, "AD_FEE_REQUIRED", "광고료는 1원 이상이어야 합니다.");
    assertPartiesUsable(o.splits.map((s) => s.partyTypeId), parties);
    const byProduct = o.splits.filter((s) => RESOLVER_ACCOUNT_KIND[parties.get(s.partyTypeId)!.resolver] === "BY_PRODUCT");
    if (byProduct.length) throw new ApiError(400, "SPLIT_PARTY_NOT_ALLOWED", "상품 공급자 유형은 부동산 배분에 쓸 수 없습니다.", { partyTypeIds: byProduct.map((s) => s.partyTypeId) });
    const sum = o.splits.reduce((a, s) => a + s.ratioBp, 0);
    if (o.splits.length && sum !== BP_SCALE) throw new ApiError(400, "SPLIT_SUM_INVALID", "광고료 배분 합계는 100%여야 합니다.", { sumBp: sum, expectedBp: BP_SCALE });
  } else {
    const asRules: SplitRuleInput[] = o.splits.map((s) => ({ dealKind, payerSide: s.payerSide, partyTypeId: s.partyTypeId, ratioBp: s.ratioBp }));
    validateSplitRules(asRules, parties);
    const badFeeSides = (Object.keys(o.feeAmounts) as FeeSide[]).filter((s) => !PAYER_SIDES[dealKind].includes(s));
    if (badFeeSides.length) throw new ApiError(400, "SPLIT_SIDE_INVALID", "거래 종류와 수수료 부담 측이 맞지 않습니다.", { feeSides: badFeeSides });
  }
  const splits = o.splits.map((r, i): ContractOverrideSplit => {
    const fixed = RESOLVER_ACCOUNT_KIND[parties.get(r.partyTypeId)!.resolver];
    const hasAccount = !!r.accountId;
    if (fixed === null) {
      if (hasAccount || r.accountKind) throw new ApiError(400, "ACCOUNT_NOT_ALLOWED", "이 당사자 유형에는 대상 계정을 지정하지 않습니다.", { row: i, partyTypeId: r.partyTypeId });
      return { ...r, accountKind: null, accountId: null };
    }
    if (fixed === "EXPLICIT") {
      if (!hasAccount || !r.accountKind) throw new ApiError(400, "ACCOUNT_REQUIRED", "이 당사자 유형은 대상 계정(종류·ID)이 필요합니다.", { row: i, partyTypeId: r.partyTypeId });
      return { ...r };
    }
    if (fixed === "BY_PRODUCT") throw new ApiError(400, "SPLIT_PARTY_NOT_ALLOWED", "상품 공급자 유형은 부동산 배분 규칙에 쓸 수 없습니다.", { partyTypeIds: [r.partyTypeId] }); // defensive (validateSplitRules)
    if (r.accountKind && r.accountKind !== fixed) {
      throw new ApiError(400, "ACCOUNT_KIND_MISMATCH", "대상 계정 종류가 당사자 유형과 맞지 않습니다.", { row: i, partyTypeId: r.partyTypeId, expected: fixed });
    }
    return { ...r, accountKind: hasAccount ? fixed : null, accountId: hasAccount ? r.accountId : null };
  });
  return { ...o, splits };
}
