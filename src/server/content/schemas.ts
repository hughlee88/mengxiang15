/**
 * Request bodies for content create / patch. Field-level permissions: keys in ADMIN_ONLY_FIELDS may only be sent by
 * ADMIN (content:manage); a supplier sending one gets 403 FORBIDDEN {fields}. Unknown keys → 400 (strict).
 */
import { z } from "zod";
import {
  PARTNER_AREAS, PARTNER_CATEGORIES, SHOP_CATEGORY_KEYS, TOUR_AREAS, TRAVEL_UNITS, extraKeysOf, type ContentType, type ShopCategory,
} from "@/lib/content-fields";
import { zExternalLink, zLocation, zMoney } from "../listings/validate";

const keys = (o: Record<string, unknown>) => Object.keys(o) as [string, ...string[]];

/** https URL (map links). Google hosts are refused (China access rule). */
export const zMapUrl = z
  .string()
  .trim()
  .max(500)
  .refine((v) => {
    if (!v) return true;
    try {
      const u = new URL(v);
      return u.protocol === "https:" && !/(^|\.)google\.|goo\.gl$/i.test(u.hostname);
    } catch {
      return false;
    }
  }, "https 지도 링크만 입력합니다 (Google 지도 제외).");

const wechat = z.string().trim().max(40).regex(/^[A-Za-z0-9_\-.+@]*$/, "위챗 ID 형식");
const phone = z.string().trim().max(30).regex(/^[0-9+\-\s()]*$/, "전화번호 형식");

/** Korean original text (content_i18n ko row) */
export function koTextSchema(type: ContentType) {
  const extraShape = Object.fromEntries(extraKeysOf(type).map((k) => [k, z.string().max(2000).nullable().optional()]));
  return z
    .object({
      title: z.string().trim().max(100).optional(),
      desc: z.string().trim().max(3000).optional(),
      tags: z.array(z.string().trim().min(1).max(30)).max(8).optional(),
      /** merged onto the stored extra; null / "" removes a key */
      extra: z.object(extraShape).strict().optional(),
    })
    .strict();
}

const common = {
  sort: z.number().int().min(-10000).max(10000),
  /** optional external link (homepage / landing page of the business): "" / null = none; normalized http(s) href */
  linkUrl: zExternalLink,
};

const shopFields = (type: ContentType = "SHOP_ITEM") => ({
  cat: z.enum(SHOP_CATEGORY_KEYS as [ShopCategory, ...ShopCategory[]]),
  cond: z.enum(["NEW", "USED"]),
  price: zMoney,
  stock: z.number().int().min(0).max(100000),
  official: z.boolean(),
  authCertified: z.boolean(),
  sellerType: z.enum(["PLATFORM", "SELLER"]),
  sellerId: z.string().max(40).nullable(),
  /** 플랫폼 매입 상품 (PLATFORM items, ADMIN only): SUPPLIER (shopSupplierId required) / OWN_STOCK / null = not entered */
  purchaseSource: z.enum(["SUPPLIER", "OWN_STOCK"]).nullable(),
  shopSupplierId: z.string().max(40).nullable(),
  /** 매입가 (unit cost, 원, ≥ 0; ADMIN only, never shown to other roles); null = 매입가 미입력 */
  unitCost: zMoney,
  ko: koTextSchema(type),
  ...common,
});

const tourFields = () => ({
  area: z.enum(keys(TOUR_AREAS)).or(z.literal("")),
  mapUrl: zMapUrl,
  /** 지도 좌표 (exact, public): {lat, lng} or pasted text; null / "" = none */
  location: zLocation,
  staffName: z.string().trim().max(40),
  wechatId: wechat,
  agencyId: z.string().max(40).nullable(),
  ko: koTextSchema("TOUR"),
  ...common,
});

const travelFields = () => ({
  tourId: z.string().max(40).nullable(),
  price: zMoney,
  unit: z.enum(keys(TRAVEL_UNITS)),
  capacity: z.number().int().min(1).max(1000).nullable(),
  minPeople: z.number().int().min(1).max(1000).nullable(),
  days: z.number().int().min(1).max(60).nullable(),
  agencyId: z.string().max(40).nullable(),
  ko: koTextSchema("TRAVEL_PRODUCT"),
  ...common,
});

const partnerFields = () => ({
  name: z.string().trim().min(1).max(80),
  area: z.enum(keys(PARTNER_AREAS), { message: "지역을 선택하세요." }),
  category: z.enum(keys(PARTNER_CATEGORIES), { message: "업종을 선택하세요." }),
  phone,
  wechatId: wechat,
  couponCode: z.string().trim().max(40),
  mapUrl: zMapUrl,
  /** 지도 좌표 (exact, public): {lat, lng} or pasted text; null / "" = none */
  location: zLocation,
  ko: koTextSchema("PARTNER"),
  ...common,
});

export const FIELDS = {
  SHOP_ITEM: shopFields,
  TOUR: tourFields,
  TRAVEL_PRODUCT: travelFields,
  PARTNER: partnerFields,
} as const;

/** ADMIN-only body keys per type (suppliers: 403 with the list) */
export const ADMIN_ONLY_FIELDS: Record<ContentType, readonly string[]> = {
  SHOP_ITEM: ["official", "authCertified", "sellerType", "sellerId", "sort", "purchaseSource", "shopSupplierId", "unitCost"],
  TOUR: ["agencyId", "sort"],
  TRAVEL_PRODUCT: ["agencyId", "sort"],
  PARTNER: ["name", "sort"],
};

/** keys that must be present on create */
const REQUIRED_ON_CREATE: Record<ContentType, readonly string[]> = {
  SHOP_ITEM: ["cat", "cond", "price"],
  TOUR: [],
  TRAVEL_PRODUCT: ["price"],
  PARTNER: ["name"],
};

export function createSchema(type: ContentType) {
  const shape = FIELDS[type]() as Record<string, z.ZodType>;
  const req = new Set(REQUIRED_ON_CREATE[type]);
  return z.object(Object.fromEntries(Object.entries(shape).map(([k, v]) => [k, req.has(k) ? v : v.optional()]))).strict();
}

export function patchSchema(type: ContentType) {
  const shape = FIELDS[type]() as Record<string, z.ZodType>;
  return z.object(Object.fromEntries(Object.entries(shape).map(([k, v]) => [k, v.optional()]))).strict();
}

export const contentTransitionSchema = z
  .object({
    action: z.enum(["submit", "withdraw", "approve", "reject", "hide", "unhide"]),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

export function i18nPutSchema(type: ContentType) {
  const extraShape = Object.fromEntries(extraKeysOf(type).map((k) => [k, z.string().max(2000).nullable().optional()]));
  return z
    .object({
      title: z.string().trim().max(100),
      desc: z.string().trim().max(3000).default(""),
      tags: z.array(z.string().trim().min(1).max(30)).max(8).default([]),
      /** REPLACES the stored extra map (omit to keep) */
      extra: z.object(extraShape).strict().optional(),
      /** zh-CN only; ADMIN / INTERPRETER */
      reviewStatus: z.enum(["draft", "reviewed", "published"]).optional(),
      source: z.enum(["machine", "human"]).optional(),
    })
    .strict();
}
