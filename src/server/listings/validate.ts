import { z } from "zod";
import { moneyFromApi } from "@/lib/money";
import { DEAL_TYPES, DIRECTIONS, OBJ_TYPES, RENT_AREAS, estFieldsFor, type PropertyType } from "@/lib/listing-fields";
import { LANGS } from "@/lib/lang";
import { TRANSLATABLE_KEYS } from "@/lib/translatable";
import { normalizeExternalLink } from "@/lib/external-link";
import { formatE6, parseLocationInput } from "@/lib/geo";
import { TRANSITION_ACTIONS } from "./status";

const keys = <T extends Record<string, unknown>>(o: T) => Object.keys(o) as [keyof T & string, ...(keyof T & string)[]];

/** "" / whitespace → null; else trimmed */
const text = (max: number) =>
  z
    .string()
    .max(max)
    .nullable()
    .transform((s) => (s == null ? null : s.trim() || null));

/** integer won; accepts safe integer number or digit string; "" → null */
export const zMoney = z.union([z.number(), z.string(), z.null()]).transform((v, ctx) => {
  try {
    return moneyFromApi(v);
  } catch (e) {
    ctx.addIssue({ code: "custom", message: (e as Error).message });
    return z.NEVER;
  }
});

/**
 * Optional external link (src/lib/external-link.ts): "" / null → null; else the normalized http(s) href.
 * Shared by listings, content (shop / tours / travel / partners) and agencies.
 */
export const zExternalLink = z.unknown().transform((v, ctx) => {
  const r = normalizeExternalLink(v);
  if (!r.ok) {
    ctx.addIssue({ code: "custom", message: r.error });
    return z.NEVER;
  }
  return r.value;
});

/**
 * Optional map point (src/lib/geo.ts): null / "" = none; {lat, lng} or pasted text ("33.489011, 126.498302", a Naver /
 * Kakao map URL, DMS). Outside the Jeju box → 400 with a Korean message. Output: DECIMAL(9,6) strings for both columns.
 * Shared by listings, tours and partners.
 */
export const zLocation = z.unknown().transform((v, ctx): { lat: string; lng: string } | null => {
  const r = parseLocationInput(v);
  if (!r.ok) {
    ctx.addIssue({ code: "custom", message: r.error });
    return z.NEVER;
  }
  return r.value ? { lat: formatE6(r.value.latE6), lng: formatE6(r.value.lngE6) } : null;
});

/** 보증금 · 월 차임 · 매매가 below this (but above 0) are almost certainly a typo (만원 단위로 적은 값 등) → 400 */
export const MIN_PRICE_WON = 10_000;
const PRICE_LABEL = { deposit: "보증금이", rent: "월 차임이", sale: "매매가가" } as const;
/** zMoney + hard minimum: 0 (e.g. 보증금 없음) and null are fine; 1 – 9,999원 is rejected with a clear message */
const zPrice = (key: keyof typeof PRICE_LABEL) =>
  zMoney.superRefine((v, ctx) => {
    if (v !== null && v > BigInt(0) && v < BigInt(MIN_PRICE_WON))
      ctx.addIssue({ code: "custom", message: `${PRICE_LABEL[key]} 너무 작습니다 (${String(v)}원). 원 단위로 입력하세요 — 예: 50만 원 → 500000` });
  });

const int = (min: number, max: number) => z.number().int().min(min).max(max).nullable();

/** area (㎡) — not money; up to 2 decimals, stored as Decimal(10,2) string */
const zArea = z.union([z.number(), z.string(), z.null()]).transform((v, ctx) => {
  if (v === null || v === "") return null;
  const s = typeof v === "number" ? String(v) : v.trim();
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(s)) {
    ctx.addIssue({ code: "custom", message: "면적은 소수점 2자리까지의 숫자여야 합니다" });
    return z.NEVER;
  }
  return s;
});

const zDate = z
  .string()
  .nullable()
  .transform((v, ctx) => {
    if (v === null || v === "") return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v + "T00:00:00Z"))) {
      ctx.addIssue({ code: "custom", message: "날짜는 YYYY-MM-DD 형식이어야 합니다" });
      return z.NEVER;
    }
    const d = new Date(v + "T00:00:00Z");
    if (d.toISOString().slice(0, 10) !== v) {
      ctx.addIssue({ code: "custom", message: "존재하지 않는 날짜입니다" });
      return z.NEVER;
    }
    return d;
  });

export const legalPatchSchema = z
  .object({
    addr: text(200),
    areaM2: zArea,
    objType: z.enum(keys(OBJ_TYPES)).nullable(),
    dealType: z.enum(keys(DEAL_TYPES)).nullable(),
    deposit: zPrice("deposit"),
    rent: zPrice("rent"),
    sale: zPrice("sale"),
    mgmtFee: zMoney,
    mgmtItems: text(200),
    floorsTotal: int(0, 300),
    floor: text(40),
    approvalDate: zDate,
    direction: z.enum(keys(DIRECTIONS)).nullable(),
    rooms: int(0, 100),
    baths: int(0, 100),
    moveIn: text(60),
    parking: text(60),
  })
  .strict()
  .partial();

export const termsPatchSchema = z
  .object({
    /** 임대인 최소 요구 기간 (months, ≥ 1). Required for rent listings to submit / approve (src/lib/legal.ts) */
    minMonths: int(1, 120),
    maxPeople: int(0, 100),
    extraOk: z.boolean().nullable(),
    extraFee: zMoney,
    penalty: zMoney,
  })
  .strict()
  .partial();

export const areaSchema = z.enum(keys(RENT_AREAS)).nullable();

const ptext = (max: number) => z.string().max(max).nullable().optional();

/** 호실 address (structured). The server finds or creates the `properties` row by its normalized key. */
export const propertyInputSchema = z
  .object({
    sido: ptext(30),
    sigungu: ptext(30),
    addrBase: z.string().trim().min(1, "지번 또는 도로명 주소를 입력하세요").max(200),
    buildingName: ptext(100),
    dong: ptext(20),
    ho: ptext(20),
  })
  .strict();

export const listingPatchSchema = z
  .object({
    area: areaSchema.optional(),
    /** find-or-create the unit by address; null = unlink */
    property: propertyInputSchema.nullable().optional(),
    /** link an existing unit (from GET /api/properties); null = unlink */
    propertyId: z.string().min(1).max(40).nullable().optional(),
    legal: legalPatchSchema.optional(),
    terms: termsPatchSchema.optional(),
    /** validated against the listing's ptype by parseEst() */
    est: z.record(z.string(), z.union([z.string(), z.number(), z.null()])).optional(),
    /** optional external link (homepage / landing page of the office or the property); "" / null = none */
    linkUrl: zExternalLink.optional(),
    /** map point (staff only exact; customers see it snapped to ~500 m); null = none. No re-approval. */
    location: zLocation.optional(),
  })
  .strict();

export type ListingPatch = z.infer<typeof listingPatchSchema>;

/** POST /api/listings/:id/import-from */
export const importFromSchema = z
  .object({
    sourceListingId: z.string().min(1).max(40),
    parts: z
      .object({
        media: z.boolean().default(false),
        /** fixed legal particulars (+ est reference values) */
        legalFixed: z.boolean().default(false),
        /** building scope only: also copy these unit-specific legal items */
        legalExtra: z.array(z.enum(["floor", "direction"])).max(2).default([]),
        /** building scope only: also copy interior media (flagged sibling_unit, hidden until ADMIN confirms) */
        interiorMedia: z.boolean().default(false),
        terms: z.boolean().default(false),
        text: z.boolean().default(false),
        translations: z.boolean().default(false),
      })
      .strict(),
  })
  .strict()
  .refine((v) => v.parts.media || v.parts.legalFixed || v.parts.terms || v.parts.text || v.parts.translations, { message: "불러올 항목을 하나 이상 고르세요", path: ["parts"] });

export type ImportParts = z.infer<typeof importFromSchema>["parts"];

export const listingCreateSchema = listingPatchSchema.extend({
  sec: z.enum(["rent", "estate"]),
  ptype: z.enum(["apt", "house", "officetel", "shop", "accommodation", "land"]).nullable().optional(),
});

/** Validate est keys/types for the listing's ptype (demo estFor). Merges onto the existing est object. */
export function parseEst(
  ptype: PropertyType | null | undefined,
  input: Record<string, string | number | null>,
): { ok: true; value: Record<string, string | number> } | { ok: false; issues: string[] } {
  const defs = estFieldsFor({ ptype });
  const issues: string[] = [];
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(input)) {
    const d = defs.find((f) => f.key === k);
    if (!d) {
      issues.push(`est.${k}: 이 유형에 없는 항목입니다`);
      continue;
    }
    if (v === null || v === "") continue; // removal
    if (d.type === "n") {
      const n = typeof v === "number" ? v : Number(String(v).trim());
      if (!Number.isFinite(n) || n < 0 || n > 1e7) issues.push(`est.${k}: 숫자여야 합니다`);
      else out[k] = Math.round(n * 100) / 100; // distance/minutes/area — not money
    } else {
      const s = String(v).trim();
      if (s.length > 200) issues.push(`est.${k}: 200자 이하`);
      else if (s) out[k] = s;
    }
  }
  return issues.length ? { ok: false, issues } : { ok: true, value: out };
}

export const i18nPutSchema = z
  .object({
    title: z.string().trim().max(100),
    desc: z.string().trim().max(3000).default(""),
    tags: z.array(z.string().trim().min(1).max(30)).max(8).default([]),
    /** ADMIN/INTERPRETER only. Omit to keep (or, for non-reviewers, reset to draft on change). */
    reviewStatus: z.enum(["draft", "reviewed", "published"]).optional(),
    /** zh-CN only: 'machine' (auto draft, W3) or 'human' */
    source: z.enum(["original", "machine", "human"]).optional(),
    /**
     * zh-CN only: translations of free-text legal/est values, keyed like listing_i18n.fields
     * ("addr", "mgmtItems", "floor", "moveIn", "parking", "est.<key>"). Omit to keep the stored map;
     * when given it REPLACES the map (empty strings are dropped).
     */
    fields: z.record(z.string(), z.string().max(300)).optional(),
    /**
     * zh-CN: field keys whose (unchanged) translation the translator confirms as still correct for the current
     * Korean value (clears per-field staleness). Changed translations are refreshed automatically.
     */
    confirmFields: z.array(z.string().max(40)).max(40).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    for (const k of v.confirmFields ?? [])
      if (!TRANSLATABLE_KEYS.includes(k)) ctx.addIssue({ code: "custom", path: ["confirmFields"], message: `번역할 수 없는 항목입니다: ${k}` });
    for (const k of Object.keys(v.fields ?? {}))
      if (!TRANSLATABLE_KEYS.includes(k)) ctx.addIssue({ code: "custom", path: ["fields", k], message: `번역할 수 없는 항목입니다: ${k}` });
  });

export const officeI18nPutSchema = z
  .object({
    name: z.string().trim().max(100).default(""),
    addr: z.string().trim().max(200).default(""),
    brokerName: z.string().trim().max(60).default(""),
    reviewStatus: z.enum(["draft", "reviewed", "published"]).optional(),
    source: z.enum(["machine", "human"]).optional(),
  })
  .strict();

export const langParam = z.enum(LANGS);

export const transitionSchema = z
  .object({
    action: z.enum(TRANSITION_ACTIONS),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();
