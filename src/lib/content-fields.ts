/**
 * Content (non-listing) definitions — 购物 / 景点 / 旅游产品 / 商家 (HANDOFF 2.7, demo SHOPCAT / openItem / openTour /
 * openAd). Shared by server and UI; no server-only imports here.
 *
 * Customer-visible TEXT of every content type lives in content_i18n:
 *   title / desc / tags + `extra` (the free-text keys below). The ko row is the Korean original typed by the owner;
 *   zh-CN / en rows are machine drafts → interpreter review → published (HANDOFF 2.8).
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

type Label = { ko: string; zh: string; en: string };

export type ShopCategory = "luxury" | "living" | "special";
/** demo SHOPCAT */
export const SHOP_CATEGORIES: Record<ShopCategory, Label> = {
  luxury: { ko: "명품", zh: "奢侈品", en: "Luxury" },
  living: { ko: "생활용품", zh: "生活用品", en: "Daily goods" },
  special: { ko: "SPECIAL OFFER", zh: "SPECIAL OFFER", en: "SPECIAL OFFER" },
};

export type ItemCondition = "NEW" | "USED";
export const ITEM_CONDITIONS: Record<ItemCondition, Label> = {
  NEW: { ko: "새 상품", zh: "全新", en: "New" },
  USED: { ko: "중고", zh: "二手", en: "Used" },
};

/** region codes for tours (Jeju) */
export const TOUR_AREAS: Record<string, Label> = {
  jeju_city: { ko: "제주시", zh: "济州市", en: "Jeju City" },
  seogwipo: { ko: "서귀포시", zh: "西归浦市", en: "Seogwipo" },
  east: { ko: "동부", zh: "东部", en: "East" },
  west: { ko: "서부", zh: "西部", en: "West" },
  island: { ko: "부속 섬", zh: "附属岛屿", en: "Islets" },
};

/** region codes for partner shops (same as rental areas, demo AREAS) */
export const PARTNER_AREAS: Record<string, Label> = {
  nohyeong: { ko: "노형동", zh: "老衡洞", en: "Nohyeong" },
  yeon: { ko: "연동", zh: "莲洞", en: "Yeon-dong" },
  other: { ko: "기타", zh: "其他", en: "Other" },
};

export const PARTNER_CATEGORIES: Record<string, Label> = {
  food: { ko: "음식점", zh: "餐饮", en: "Restaurant" },
  exchange: { ko: "환전", zh: "外币兑换", en: "Currency exchange" },
  beauty: { ko: "미용", zh: "美容", en: "Beauty" },
  shopping: { ko: "쇼핑", zh: "购物", en: "Shopping" },
  service: { ko: "생활 서비스", zh: "生活服务", en: "Services" },
  other: { ko: "기타", zh: "其他", en: "Other" },
};

export const TRAVEL_UNITS: Record<string, Label> = {
  per_person: { ko: "1인", zh: "每人", en: "per person" },
  per_group: { ko: "1팀", zh: "每团", en: "per group" },
  per_vehicle: { ko: "1대(차량)", zh: "每车", en: "per vehicle" },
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
    { key: "cancellation", ko: "취소·환불 안내", zh: "取消与退款说明", max: 1000 },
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

/** 중고 판매 요청 (SELL_REQUEST) — demo openSell form (cat: living | luxury) */
export const SELL_REQUEST_CATEGORIES: readonly ShopCategory[] = ["living", "luxury"];
