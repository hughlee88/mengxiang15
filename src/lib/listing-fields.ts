/**
 * Listing field definitions — ported from demo/index.html constants (AREAS, PT, MC, catsFor, LEG, OFF,
 * TERMS, EST, OBJ, DEAL, DIR, LV). Shared by server and UI; no server-only imports here.
 * Enum keys mirror prisma/schema.prisma enums.
 */

export type ListingSec = "rent" | "estate";
export type PropertyType = "apt" | "house" | "officetel" | "shop" | "accommodation" | "land";
/** contracted = 계약 완료(비공개): off customer screens, approval + translations kept (relist → approved) */
export type ListingStatus = "draft" | "pending" | "approved" | "hidden" | "contracted";
export type RentArea = "nohyeong" | "yeon" | "gujeju" | "other";
export type ObjType = "APT" | "HOUSE" | "MULTIPLEX" | "MULTI_HOUSEHOLD" | "OFFICETEL" | "SHOP" | "ACCOMMODATION" | "LAND";
export type DealType = "MONTHLY" | "JEONSE" | "SALE" | "LEASE";
export type Direction = "S" | "SE" | "SW" | "E" | "W" | "N" | "NE" | "NW";
export type DefectLevel = "severe" | "moderate" | "minor";
export type MediaCategory =
  | "main" | "extra" | "exterior" | "entrance" | "room" | "living" | "bath" | "kitchen"
  | "balcony" | "view" | "items" | "defects" | "mapWide" | "mapDetail";

type Label = { ko: string; zh: string };

export const RENT_AREAS: Record<RentArea, Label> = {
  nohyeong: { ko: "노형동", zh: "老衡洞" },
  yeon: { ko: "연동", zh: "莲洞" },
  gujeju: { ko: "구제주", zh: "老济州" },
  other: { ko: "기타", zh: "其他" },
};

export const PROPERTY_TYPES: Record<PropertyType, Label> = {
  apt: { ko: "아파트(공동주택)", zh: "公寓" },
  house: { ko: "단독주택", zh: "独栋住宅" },
  officetel: { ko: "오피스텔", zh: "商住公寓" },
  shop: { ko: "상가", zh: "商铺" },
  accommodation: { ko: "숙박시설", zh: "住宿设施" },
  land: { ko: "토지", zh: "土地" },
};

export const OBJ_TYPES: Record<ObjType, Label> = {
  APT: { ko: "아파트", zh: "公寓" },
  HOUSE: { ko: "단독주택", zh: "独栋住宅" },
  MULTIPLEX: { ko: "다세대·연립", zh: "低层公寓（多世代·联立）" },
  MULTI_HOUSEHOLD: { ko: "다가구(원룸)", zh: "多户住宅（单间）" },
  OFFICETEL: { ko: "오피스텔", zh: "商住公寓" },
  SHOP: { ko: "상가", zh: "商铺" },
  ACCOMMODATION: { ko: "숙박시설", zh: "住宿设施" },
  LAND: { ko: "토지", zh: "土地" },
};

export const DEAL_TYPES: Record<DealType, Label> = {
  MONTHLY: { ko: "월세", zh: "月租" },
  JEONSE: { ko: "전세", zh: "全租（传贳）" },
  SALE: { ko: "매매", zh: "买卖" },
  LEASE: { ko: "임대", zh: "租赁" },
};

export const DIRECTIONS: Record<Direction, Label> = {
  S: { ko: "남향", zh: "朝南" },
  SE: { ko: "남동향", zh: "朝东南" },
  SW: { ko: "남서향", zh: "朝西南" },
  E: { ko: "동향", zh: "朝东" },
  W: { ko: "서향", zh: "朝西" },
  N: { ko: "북향", zh: "朝北" },
  NE: { ko: "북동향", zh: "朝东北" },
  NW: { ko: "북서향", zh: "朝西北" },
};

export const DEFECT_LEVELS: Record<DefectLevel, Label> = {
  severe: { ko: "중", zh: "较重" },
  moderate: { ko: "보통", zh: "一般" },
  minor: { ko: "경미", zh: "轻微" },
};

/** HANDOFF 3.5 / demo MC: [label, max count, kind] */
export const MEDIA_CATEGORIES: Record<MediaCategory, Label & { max: number; kind: "video" | "photo" }> = {
  main: { ko: "대표 영상", zh: "视频看房", max: 1, kind: "video" },
  extra: { ko: "추가 동영상", zh: "更多视频", max: 2, kind: "video" },
  exterior: { ko: "건물 외관", zh: "建筑外观", max: 1, kind: "photo" },
  entrance: { ko: "현관", zh: "玄关", max: 1, kind: "photo" },
  room: { ko: "방", zh: "房间", max: 5, kind: "photo" },
  living: { ko: "거실", zh: "客厅", max: 2, kind: "photo" },
  bath: { ko: "화장실", zh: "卫生间", max: 3, kind: "photo" },
  kitchen: { ko: "주방", zh: "厨房", max: 2, kind: "photo" },
  balcony: { ko: "베란다", zh: "阳台", max: 2, kind: "photo" },
  view: { ko: "바깥 뷰", zh: "窗外景观", max: 2, kind: "photo" },
  items: { ko: "집기류", zh: "家具家电", max: 10, kind: "photo" },
  defects: { ko: "하자", zh: "瑕疵", max: 10, kind: "photo" },
  mapWide: { ko: "광역 위치도", zh: "区域位置图", max: 1, kind: "photo" },
  mapDetail: { ko: "상세 위치도", zh: "详细位置图", max: 1, kind: "photo" },
};

const FULL: MediaCategory[] = [
  "main", "extra", "exterior", "entrance", "room", "living", "bath", "kitchen", "balcony", "view", "items", "defects",
];

/** demo catsFor(): which media categories a listing may use. Land: video + 현장 사진 + 위치도 2종. */
export function mediaCategoriesFor(l: { sec: ListingSec; ptype?: PropertyType | null }): MediaCategory[] {
  if (l.sec === "rent") return FULL;
  if (l.ptype === "land") return ["main", "extra", "exterior", "mapWide", "mapDetail"];
  return [...FULL, "mapWide"];
}

/** demo catLabel(): land 'exterior' is labelled 현장 사진 / 现场照片 */
export function mediaCategoryLabel(l: { ptype?: PropertyType | null }, k: MediaCategory, lang: "ko" | "zh"): string {
  if (l.ptype === "land" && k === "exterior") return lang === "zh" ? "现场照片" : "현장 사진";
  return MEDIA_CATEGORIES[k][lang];
}

export type FieldType = "t" | "n" | "money" | "int" | "s" | "d" | "b";

export interface LegalFieldDef {
  key: LegalKey;
  ko: string;
  zh: string;
  type: FieldType;
  /** select options (enum keys) */
  options?: readonly string[];
  /** ★ building only — skipped for land */
  buildingOnly?: boolean;
}

export type LegalKey =
  | "addr" | "areaM2" | "objType" | "dealType" | "deposit" | "rent" | "sale" | "mgmtFee" | "mgmtItems"
  | "floorsTotal" | "floor" | "approvalDate" | "direction" | "rooms" | "baths" | "moveIn" | "parking";

/** 법정 표시 항목 (공인중개사법 제18조의2 · 시행령 제17조의2 · 국토부 고시) — demo LEG, same order */
export const LEGAL_FIELDS: readonly LegalFieldDef[] = [
  { key: "addr", ko: "소재지", zh: "所在地", type: "t" },
  { key: "areaM2", ko: "면적(㎡)", zh: "面积（㎡）", type: "n" },
  { key: "objType", ko: "중개대상물 종류", zh: "物业类型", type: "s", options: Object.keys(OBJ_TYPES) },
  { key: "dealType", ko: "거래 형태", zh: "交易形式", type: "s", options: Object.keys(DEAL_TYPES) },
  { key: "deposit", ko: "보증금(원)", zh: "押金", type: "money" },
  { key: "rent", ko: "월 차임(원)", zh: "月租", type: "money" },
  { key: "sale", ko: "매매가(원)", zh: "售价", type: "money" },
  { key: "mgmtFee", ko: "관리비(원/월)", zh: "管理费（每月）", type: "money", buildingOnly: true },
  { key: "mgmtItems", ko: "관리비 포함 항목", zh: "管理费包含项目", type: "t", buildingOnly: true },
  { key: "floorsTotal", ko: "건물 총 층수", zh: "总楼层", type: "int", buildingOnly: true },
  { key: "floor", ko: "해당 층", zh: "所在楼层", type: "t", buildingOnly: true },
  { key: "approvalDate", ko: "사용승인일(준공일)", zh: "使用批准日（竣工日期）", type: "d", buildingOnly: true },
  { key: "direction", ko: "방향", zh: "朝向", type: "s", options: Object.keys(DIRECTIONS), buildingOnly: true },
  { key: "rooms", ko: "방 수", zh: "房间数", type: "int", buildingOnly: true },
  { key: "baths", ko: "욕실 수", zh: "卫生间数", type: "int", buildingOnly: true },
  { key: "moveIn", ko: "입주 가능일", zh: "可入住日期", type: "t", buildingOnly: true },
  { key: "parking", ko: "주차 대수", zh: "停车位数量", type: "t", buildingOnly: true },
];

export type OfficeKey = "name" | "addr" | "tel" | "regNo" | "brokerName";

/** 중개사무소 표시 5항목 — demo OFF (demo key `broker` = brokerName) */
export const OFFICE_FIELDS: readonly { key: OfficeKey; ko: string; zh: string }[] = [
  { key: "name", ko: "중개사무소 명칭", zh: "中介事务所名称" },
  { key: "addr", ko: "사무소 소재지", zh: "事务所地址" },
  { key: "tel", ko: "연락처", zh: "联系电话" },
  { key: "regNo", ko: "등록번호", zh: "开设登记编号" },
  { key: "brokerName", ko: "개업공인중개사 성명", zh: "持证中介姓名" },
];

export type TermsKey = "minMonths" | "maxPeople" | "extraOk" | "extraFee" | "penalty";

/** 임대 조건 — demo TERMS */
export const TERMS_FIELDS: readonly { key: TermsKey; ko: string; type: FieldType }[] = [
  { key: "minMonths", ko: "임대인 최소 요구 기간(개월)", type: "int" },
  { key: "maxPeople", ko: "권장 최대 상주 인원(명)", type: "int" },
  { key: "extraOk", ko: "초과 인원 허용", type: "b" },
  { key: "extraFee", ko: "초과 1인당 추가 임대료(원/월)", type: "money" },
  { key: "penalty", ko: "위반 시 벌칙금(원)", type: "money" },
];

export interface EstFieldDef {
  key: string;
  ko: string;
  zh: string;
  type: "n" | "t";
}

const E = (key: string, ko: string, type: "n" | "t"): EstFieldDef => ({ key, ko, zh: EST_ZH[key] ?? "", type });
const EST_ZH: Record<string, string> = {
  km: "到梦想大厦距离", min: "车程", nearby: "周边行情", official: "公示价格", appraisal: "评估价格", landArea: "土地面积",
  zoning: "城市规划用途地域·地区", bNearby: "建筑物周边行情", bOfficial: "建筑物公示价格", bAppraisal: "建筑物评估价格",
  lNearby: "土地周边行情", lOfficial: "土地公示价格", lAppraisal: "土地评估价格", lot: "地块编号",
};

/** 부동산 추가 항목 — demo EST */
export const EST_FIELDS: Record<"common" | "house" | "land", readonly EstFieldDef[]> = {
  common: [E("km", "드림타워까지 거리(km)", "n"), E("min", "차량 소요 시간(분)", "n"), E("nearby", "주변 시세", "t"), E("official", "공시가격", "t"), E("appraisal", "평가가격", "t")],
  house: [
    E("km", "드림타워까지 거리(km)", "n"), E("min", "차량 소요 시간(분)", "n"), E("landArea", "대지 면적(㎡)", "n"),
    E("zoning", "도시계획 용도지역·지구", "t"), E("bNearby", "건축물 주변 시세", "t"), E("bOfficial", "건축물 공시가격", "t"),
    E("bAppraisal", "건축물 평가가격", "t"), E("lNearby", "토지 주변 시세", "t"), E("lOfficial", "토지 공시가격", "t"), E("lAppraisal", "토지 평가가격", "t"),
  ],
  land: [
    E("lot", "지번(1필지 또는 전체 필지)", "t"), E("zoning", "도시계획 용도지역·지구", "t"), E("km", "드림타워까지 거리(km)", "n"),
    E("min", "차량 소요 시간(분)", "n"), E("nearby", "주변 시세", "t"), E("official", "공시가격", "t"), E("appraisal", "평가가격", "t"),
  ],
};

/** demo estFor() — only for sec=estate. 숙박시설 is sold with its land and building → the same items as 단독주택 */
export function estFieldsFor(l: { ptype?: PropertyType | null }): readonly EstFieldDef[] {
  return l.ptype === "house" || l.ptype === "accommodation" ? EST_FIELDS.house : l.ptype === "land" ? EST_FIELDS.land : EST_FIELDS.common;
}

/** demo blank(): default 중개대상물 종류 / 거래 형태 for a new listing */
export function defaultLegalFor(sec: ListingSec, ptype?: PropertyType | null): { objType: ObjType; dealType: DealType } {
  const objType: ObjType =
    ptype === "land" ? "LAND" : ptype === "apt" ? "APT" : ptype === "house" ? "HOUSE" : ptype === "officetel" ? "OFFICETEL" : ptype === "shop" ? "SHOP" : ptype === "accommodation" ? "ACCOMMODATION" : "MULTI_HOUSEHOLD";
  return { objType, dealType: sec === "rent" ? "MONTHLY" : "SALE" };
}

// ───────────── 이전 자료 불러오기 (import from an earlier listing, 2026-12-04) ─────────────

/** legal items that describe the unit itself (copied from an earlier listing of the SAME unit) */
export const UNIT_FIXED_LEGAL_KEYS: readonly LegalKey[] = ["addr", "areaM2", "objType", "floorsTotal", "floor", "approvalDate", "direction", "rooms", "baths", "parking", "mgmtItems"];
/** legal items shared by units of one building (copied from ANOTHER unit of the same building); addr / floor / direction are not */
export const BUILDING_FIXED_LEGAL_KEYS: readonly LegalKey[] = ["objType", "floorsTotal", "approvalDate", "parking", "mgmtItems", "rooms", "baths", "areaM2"];
/** deal terms — never copied (they change with every listing) */
export const VARIABLE_LEGAL_KEYS: readonly LegalKey[] = ["dealType", "deposit", "rent", "sale", "mgmtFee", "moveIn"];
/** est (부동산 추가 항목) keys copied by a building-scope import (location / zoning); unit scope copies all */
export const BUILDING_EST_KEYS: readonly string[] = ["km", "min", "zoning", "lot", "landArea"];

/** media categories shared by the units of a building (building-scope import copies these by default) */
export const BUILDING_COMMON_MEDIA: readonly MediaCategory[] = ["exterior", "entrance", "mapWide", "mapDetail"];
/** never copied from another unit */
export const NEVER_FROM_OTHER_UNIT_MEDIA: readonly MediaCategory[] = ["defects"];
/** media flag of interior media copied from another unit: hidden from customers until ADMIN confirms it */
export const SIBLING_UNIT_FLAG = "sibling_unit";
