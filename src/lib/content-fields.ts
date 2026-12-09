/**
 * Content (non-listing) definitions — 购物 / 景点 / 旅游产品 / 商家 (HANDOFF 2.7, demo SHOPCAT / openItem / openTour /
 * openAd). Shared by server and UI; no server-only imports here.
 *
 * Customer-visible TEXT of every content type lives in content_i18n:
 *   title / desc / tags + `extra` (the free-text keys below). The ko row is the Korean original typed by the owner;
 *   zh-CN rows are machine drafts → interpreter review → published (HANDOFF 2.8).
 */

export type ContentType = "SHOP_ITEM" | "TOUR" | "TRAVEL_PRODUCT" | "PARTNER";
export const CONTENT_TYPES: readonly ContentType[] = ["SHOP_ITEM", "TOUR", "TRAVEL_PRODUCT", "PARTNER"];

/** URL segment ↔ type: /api/content/shop-items/:id, /tours, /travel-products, /partners */
export const CONTENT_SLUGS: Record<string, ContentType> = {
  "shop-items": "SHOP_ITEM",
  tours: "TOUR",
  "travel-products": "TRAVEL_PRODUCT",
  partners: "PARTNER",
};
export const SLUG_OF: Record<ContentType, string> = { SHOP_ITEM: "shop-items", TOUR: "tours", TRAVEL_PRODUCT: "travel-products", PARTNER: "partners" };

export type ContentStatus = "draft" | "pending" | "approved" | "hidden";

type Label = { ko: string; zh: string };

export type ShopCategory = "luxury" | "living" | "beauty" | "special";
/** demo SHOPCAT + 화장품·건강보조식품 (2026-12-09). Key order = display order everywhere. */
export const SHOP_CATEGORIES: Record<ShopCategory, Label> = {
  luxury: { ko: "명품", zh: "奢侈品" },
  living: { ko: "생활용품", zh: "生活用品" },
  beauty: { ko: "화장품·건강보조식품", zh: "护肤品·保健品" },
  special: { ko: "SPECIAL OFFER", zh: "SPECIAL OFFER" },
};
export const SHOP_CATEGORY_KEYS = Object.keys(SHOP_CATEGORIES) as ShopCategory[];

/**
 * Categories that sell new goods only (no 二手 / 중고): 화장품·건강보조식품 (2026-12-09 owner decision). The server
 * rejects cond USED for them; the customer list shows no 新旧 filter chips.
 */
export const NEW_ONLY_CATEGORIES: readonly ShopCategory[] = ["beauty"];
export const isNewOnlyCategory = (cat: string | null | undefined) => (NEW_ONLY_CATEGORIES as readonly string[]).includes(cat ?? "");
/** categories without the 全部 / 全新 / 二手 filter chips (SPECIAL OFFER: demo renderShop; new-only categories) */
export const noCondFilter = (cat: string | null | undefined) => cat === "special" || isNewOnlyCategory(cat);

export type ItemCondition = "NEW" | "USED";
export const ITEM_CONDITIONS: Record<ItemCondition, Label> = {
  NEW: { ko: "새 상품", zh: "全新" },
  USED: { ko: "중고", zh: "二手" },
};

/** region codes for tours (Jeju) */
export const TOUR_AREAS: Record<string, Label> = {
  jeju_city: { ko: "제주시", zh: "济州市" },
  seogwipo: { ko: "서귀포시", zh: "西归浦市" },
  east: { ko: "동부", zh: "东部" },
  west: { ko: "서부", zh: "西部" },
  island: { ko: "부속 섬", zh: "附属岛屿" },
};

/** region codes for partner shops (all of Jeju). Required when a partner is saved. */
export const PARTNER_AREAS: Record<string, Label> = {
  new_jeju: { ko: "신제주", zh: "新济州" },
  old_jeju: { ko: "구제주", zh: "老济州" },
  seogwipo: { ko: "서귀포시", zh: "西归浦市" },
  east: { ko: "동부", zh: "东部" },
  west: { ko: "서부", zh: "西部" },
  island: { ko: "부속섬", zh: "附属岛屿" },
};

/** partner business types (order = chip order on the customer screen) */
export const PARTNER_CATEGORIES: Record<string, Label> = {
  food: { ko: "음식점", zh: "餐饮" },
  exchange: { ko: "환전", zh: "外币兑换" },
  medical: { ko: "의료", zh: "医疗" },
  beauty: { ko: "미용", zh: "美容美发" },
  shopping: { ko: "쇼핑", zh: "购物" },
  lodging: { ko: "숙박", zh: "住宿" },
  service: { ko: "생활 서비스", zh: "生活服务" },
  other: { ko: "기타", zh: "其他" },
};

/** customer label of a partner region code ("" for an unknown / empty code) */
export function partnerAreaLabel(code: string | null | undefined, locale: string): string {
  const l = code ? PARTNER_AREAS[code] : undefined;
  return l ? (locale === "ko" ? l.ko : l.zh) : "";
}

export const TRAVEL_UNITS: Record<string, Label> = {
  per_person: { ko: "1인", zh: "每人" },
  per_group: { ko: "1팀", zh: "每团" },
  per_vehicle: { ko: "1대(차량)", zh: "每车" },
};

export interface ExtraFieldDef {
  key: string;
  ko: string;
  zh: string;
  max: number;
}

/** Free-text keys of content_i18n.extra per type (translated & reviewed like title/desc). */
export const CONTENT_EXTRA_FIELDS: Record<ContentType, readonly ExtraFieldDef[]> = {
  SHOP_ITEM: [{ key: "defect", ko: "하자 설명", zh: "瑕疵说明", max: 500 }],
  TOUR: [
    { key: "address", ko: "주소", zh: "地址", max: 200 },
    { key: "openHours", ko: "운영 시간", zh: "开放时间", max: 200 },
  ],
  TRAVEL_PRODUCT: [
    { key: "schedule", ko: "일정", zh: "行程", max: 2000 },
    { key: "inclusions", ko: "포함 사항", zh: "费用包含", max: 1000 },
    { key: "exclusions", ko: "불포함 사항", zh: "费用不含", max: 1000 },
    // no per-product cancellation text: the system refund policy (setting travel.booking.policy) is shown instead
    { key: "meetingPoint", ko: "집합 장소", zh: "集合地点", max: 200 },
  ],
  PARTNER: [
    { key: "address", ko: "주소", zh: "地址", max: 200 },
    { key: "openHours", ko: "영업 시간", zh: "营业时间", max: 200 },
    { key: "benefit", ko: "플랫폼 고객 혜택", zh: "平台用户专享优惠", max: 1000 },
    { key: "benefitShort", ko: "혜택 한 줄 요약", zh: "优惠摘要", max: 60 },
  ],
};

export const extraKeysOf = (t: ContentType) => CONTENT_EXTRA_FIELDS[t].map((f) => f.key);

/** Media slots per content type (generic categories photo / video; tours may add a map image). */
export const CONTENT_MEDIA_SLOTS: Record<ContentType, Partial<Record<"photo" | "video" | "mapWide", { max: number; kind: "photo" | "video"; ko: string }>>> = {
  SHOP_ITEM: { photo: { max: 10, kind: "photo", ko: "상품 사진" }, video: { max: 1, kind: "video", ko: "상품 영상" } },
  TOUR: { photo: { max: 10, kind: "photo", ko: "관광지 사진" }, video: { max: 1, kind: "video", ko: "관광지 영상" }, mapWide: { max: 1, kind: "photo", ko: "위치도" } },
  TRAVEL_PRODUCT: { photo: { max: 10, kind: "photo", ko: "상품 사진" }, video: { max: 1, kind: "video", ko: "상품 영상" } },
  PARTNER: { video: { max: 1, kind: "video", ko: "소개 영상" }, photo: { max: 10, kind: "photo", ko: "상품 사진" } },
};

/**
 * 내 물건 팔기 / 我要卖 (SELL_REQUEST) — living only since 2026-12-09 (the button was removed from 명품 / SPECIAL OFFER;
 * older luxury requests stay as they are).
 */
export const SELL_REQUEST_CATEGORIES = ["living"] as const satisfies readonly ShopCategory[];

/** 구해 주세요 / 帮我找 (FIND_REQUEST) — sections that show the button (not SPECIAL OFFER) */
export const FIND_REQUEST_CATEGORIES = ["luxury", "living", "beauty"] as const satisfies readonly ShopCategory[];
