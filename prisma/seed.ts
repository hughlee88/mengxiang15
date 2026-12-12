/**
 * DEV-ONLY seed. Refuses to run when NODE_ENV=production.
 * Accounts: see prisma/SEED_ACCOUNTS.md. Re-runnable (seed rows have fixed ids and are replaced).
 *
 * Run: npm run db:seed   (after npm run db:migrate)
 */
import "dotenv/config";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { hash } from "@node-rs/argon2";
import { PrismaClient, type Prisma } from "../src/server/db/generated/client";
import { probeFile } from "../src/server/media/probe";
import { nextListingNo } from "../src/server/listings/number";
import { cleanPropertyInput, propertyKeys } from "../src/lib/property-key";
import { fieldSourcesFor } from "../src/lib/translatable";
import { nextStoreCode } from "../src/server/stores/code";
import { makePhotoThumb } from "../src/server/media/thumb";
import { seedContent } from "./seed-content";

if (process.env.NODE_ENV === "production") {
  console.error("Refusing to seed: NODE_ENV=production. The seed is for local development only.");
  process.exit(1);
}

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
const ROOT = path.resolve(__dirname, "..");
const DEMO_MEDIA = path.join(ROOT, "demo", "media");
const STORAGE = path.resolve(ROOT, process.env.STORAGE_DIR ?? "./storage");

const DEV_PASSWORD = "m15-dev-2026!";
const DEV_PIN = "258014";

const OFFICE_ID = "seed_office_1";
const STORE_ID = "seed_store_1";
const STORE2_ID = "seed_store_2";
const STORE3_ID = "seed_store_3";
/** demo customer's browser (m15_vid cookie format v + 32 hex) */
const DEMO_VISITOR = "v00000000000000000000000000000d01";
const INQUIRY_ID = "seed_inq_1";
const OFFICE2_ID = "seed_office_2";

/**
 * 호실 (properties) of the seed listings (2026-12-04 이전 자료 불러오기). Sample addresses. seed_r1's unit also has an
 * older hidden listing of another office (seed_r1_prev) to demonstrate the unit history / import.
 */
const SEED_PROPERTIES: Record<string, { sigungu: string; addrBase: string; buildingName: string; dong?: string; ho: string }> = {
  seed_prop_r1: { sigungu: "제주시", addrBase: "노형동 900-1", buildingName: "모드니하우스(예시)", ho: "601" },
  seed_prop_r2: { sigungu: "제주시", addrBase: "노형동 900-2", buildingName: "노형원룸(예시)", ho: "301" },
  seed_prop_r3: { sigungu: "제주시", addrBase: "연동 200-1", buildingName: "연동투룸(예시)", ho: "901" },
  seed_prop_r4: { sigungu: "제주시", addrBase: "도두동 300-1", buildingName: "도두원룸(예시)", ho: "501" },
};

type Cat = "main" | "room" | "living" | "view" | "items" | "defects" | "exterior" | "mapWide" | "mapDetail";
type SeedMedia = { cat: Cat; file: string; lv?: "severe" | "moderate" | "minor"; note?: string };

interface SeedListing {
  id: string;
  /** default rent */
  sec?: "rent" | "estate";
  ptype?: "apt" | "house" | "officetel" | "shop" | "land";
  est?: Record<string, string | number>;
  status: "approved" | "pending" | "hidden";
  /** default OFFICE_ID */
  office?: string;
  /** 호실 (properties) — key of SEED_PROPERTIES */
  property?: string;
  /** days before now of the (first) approval; default: minutes ago */
  approvedDaysAgo?: number;
  area: "nohyeong" | "yeon" | "other" | null;
  /** broker's Korean original (listing_i18n ko row, source=original — stays draft; public ko uses it directly) */
  ko: { title: string; desc: string; tags: string[] };
  zh: { title: string; desc: string; tags: string[] };
  /** zh-CN translations of the Korean free-text legal values (listing_i18n.fields) */
  zhFields: Record<string, string>;
  legal: Omit<Prisma.ListingUncheckedCreateInput, "sec" | "officeId" | "createdBy" | "listingNo">;
  media: SeedMedia[];
}

// Derived from demo/index.html seeds r1–r4. Raw free-text legal values are KOREAN (as brokers type them);
// zh-CN translations live in listing_i18n.fields and are published with the zh-CN text.
/**
 * SAMPLE map points (round numbers near Jeju city — NOT real locations; public repo), "manual" so the geocoder never
 * replaces them. Listings without an entry have no point.
 */
const SAMPLE_COORDS: Record<string, { lat: string; lng: string; coordsSource?: string }> = {
  seed_r1: { lat: "33.480000", lng: "126.480000", coordsSource: "manual" },
  seed_r2: { lat: "33.481000", lng: "126.482000", coordsSource: "manual" },
  seed_r3: { lat: "33.490000", lng: "126.490000", coordsSource: "manual" },
  seed_e1: { lat: "33.485000", lng: "126.475000", coordsSource: "manual" },
};

const LISTINGS: SeedListing[] = [
  {
    id: "seed_r1", property: "seed_prop_r1", status: "approved", area: "nohyeong",
    ko: { title: "노형동 풀옵션 원룸(분리형)", desc: "조용한 분리형 원룸입니다. 침실과 거실이 분리되어 있고 주방에서 요리할 수 있습니다. 1층에 편의점이 있고 드림타워까지 걸어서 약 8분입니다.", tags: ["드림타워 도보 8분", "취사 가능", "세탁기"] },
    zh: { title: "老衡洞 精装一居室", desc: "安静的精装一居室，卧室和客厅分开，厨房可做饭。楼下有便利店，步行到梦想大厦约 8 分钟。", tags: ["步行8分钟到梦想大厦", "可做饭", "洗衣机"] },
    zhFields: { addr: "济州市 老衡洞（示例）", mgmtItems: "水费、网络", floor: "6楼", moveIn: "12月1日起", parking: "1辆" },
    legal: { addr: "제주시 노형동 (예시)", areaM2: "33", objType: "MULTI_HOUSEHOLD", dealType: "MONTHLY", deposit: BigInt(1000000), rent: BigInt(850000), mgmtFee: BigInt(70000), mgmtItems: "수도, 인터넷", floorsTotal: 8, floor: "6층", approvalDate: new Date("2016-05-20"), direction: "S", rooms: 1, baths: 1, moveIn: "12월 1일부터", parking: "1대", minMonths: 1, maxPeople: 2, extraOk: true, extraFee: BigInt(150000), penalty: BigInt(300000) },
    media: [
      { cat: "main", file: "r1.mp4" }, { cat: "room", file: "r1-1.jpg" }, { cat: "living", file: "r1-2.jpg" }, { cat: "view", file: "r1-3.jpg" }, { cat: "items", file: "r1-2.jpg" },
      { cat: "defects", file: "r1-3.jpg", lv: "minor", note: "窗框有轻微划痕" }, { cat: "defects", file: "r1-2.jpg", lv: "moderate", note: "沙发扶手有磨损" },
    ],
  },
  {
    id: "seed_r2", property: "seed_prop_r2", status: "approved", area: "nohyeong",
    ko: { title: "노형동 조용한 원룸", desc: "혼자 살기 좋은 원룸으로 욕실이 따로 있고 드림타워와 가장 가깝습니다. 주변에 식당과 마트가 많습니다.", tags: ["드림타워 도보 6분", "개별 욕실"] },
    zh: { title: "老衡洞 安静单间", desc: "一个人住刚刚好的单间，独立卫浴，离梦想大厦最近。附近餐厅和超市多。", tags: ["步行6分钟到梦想大厦", "独立卫浴"] },
    zhFields: { addr: "济州市 老衡洞（示例）", mgmtItems: "水费", floor: "3楼", moveIn: "随时", parking: "无" },
    legal: { addr: "제주시 노형동 (예시)", areaM2: "20", objType: "MULTI_HOUSEHOLD", dealType: "MONTHLY", deposit: BigInt(500000), rent: BigInt(650000), mgmtFee: BigInt(50000), mgmtItems: "수도", floorsTotal: 5, floor: "3층", approvalDate: new Date("2012-09-01"), direction: "E", rooms: 1, baths: 1, moveIn: "즉시 입주", parking: "없음", minMonths: 1, maxPeople: 1, extraOk: false, extraFee: null, penalty: BigInt(200000) },
    media: [{ cat: "main", file: "r2.mp4" }, { cat: "room", file: "r2-1.jpg" }, { cat: "living", file: "r2-2.jpg" }, { cat: "view", file: "r2-3.jpg" }, { cat: "items", file: "r2-2.jpg" }],
  },
  {
    id: "seed_r3", property: "seed_prop_r3", status: "approved", area: "yeon",
    ko: { title: "연동 투룸 아파트", desc: "친구나 가족이 함께 살기 좋은 투룸입니다. 방 2개와 거실, 엘리베이터가 있습니다. 연동 상권에 식당이 많습니다.", tags: ["2~3인 적합", "엘리베이터", "취사 가능"] },
    zh: { title: "莲洞 两居室公寓", desc: "朋友或家人一起住的两居室，两间卧室加客厅，带电梯。莲洞商圈餐厅多。", tags: ["适合2–3人", "有电梯", "可做饭"] },
    zhFields: { addr: "济州市 莲洞（示例）", mgmtItems: "水费、网络、公共电费", floor: "9楼", moveIn: "12月10日起", parking: "1辆" },
    legal: { addr: "제주시 연동 (예시)", areaM2: "52", objType: "MULTIPLEX", dealType: "MONTHLY", deposit: BigInt(1500000), rent: BigInt(1100000), mgmtFee: BigInt(90000), mgmtItems: "수도, 인터넷, 공용 전기", floorsTotal: 10, floor: "9층", approvalDate: new Date("2018-03-15"), direction: "SW", rooms: 2, baths: 1, moveIn: "12월 10일부터", parking: "1대", minMonths: 1, maxPeople: 3, extraOk: true, extraFee: BigInt(100000), penalty: BigInt(300000) },
    media: [{ cat: "main", file: "r3.mp4" }, { cat: "room", file: "r3-1.jpg" }, { cat: "living", file: "r3-2.jpg" }, { cat: "view", file: "r3-3.jpg" }, { cat: "items", file: "r3-2.jpg" }],
  },
  {
    id: "seed_r4", property: "seed_prop_r4", status: "approved", area: "other",
    ko: { title: "도두동 햇살 좋은 원룸", desc: "남향 원룸으로 낮에 햇빛이 잘 듭니다. 건물 앞에 버스 정류장이 있어 공항과 시내 가기 편합니다.", tags: ["남향", "버스 정류장 근처"] },
    zh: { title: "道头洞 阳光单间", desc: "朝南单间，白天阳光好。公交站在楼下，去机场和市区都方便。", tags: ["朝南", "近公交"] },
    zhFields: { addr: "济州市 道头洞（示例）", mgmtItems: "水费、网络", floor: "5楼", moveIn: "随时", parking: "无" },
    legal: { addr: "제주시 도두동 (예시)", areaM2: "23", objType: "MULTI_HOUSEHOLD", dealType: "MONTHLY", deposit: BigInt(1000000), rent: BigInt(700000), mgmtFee: BigInt(60000), mgmtItems: "수도, 인터넷", floorsTotal: 6, floor: "5층", approvalDate: new Date("2015-11-02"), direction: "S", rooms: 1, baths: 1, moveIn: "즉시 입주", parking: "없음", minMonths: 2, maxPeople: 1, extraOk: false, extraFee: null, penalty: BigInt(200000) },
    media: [{ cat: "main", file: "r4.mp4" }, { cat: "room", file: "r4-1.jpg" }, { cat: "living", file: "r4-2.jpg" }, { cat: "view", file: "r4-3.jpg" }, { cat: "items", file: "r4-2.jpg" }],
  },
  {
    // pending, missing legal fields (사용승인일, 방향) → approve must be blocked
    id: "seed_r5_pending", status: "pending", area: "yeon",
    ko: { title: "연동 리모델링 원룸(심사 중)", desc: "예시: 사용승인일과 방향이 비어 있어 승인할 수 없습니다.", tags: ["예시"] },
    zh: { title: "莲洞 新装修单间（审核中）", desc: "示例：缺少使用批准日和朝向，无法通过审核。", tags: ["示例"] },
    zhFields: { addr: "济州市 莲洞（示例）", mgmtItems: "水费", floor: "2楼", moveIn: "随时", parking: "无" },
    legal: { addr: "제주시 연동 (예시)", areaM2: "25.5", objType: "MULTI_HOUSEHOLD", dealType: "MONTHLY", deposit: BigInt(1000000), rent: BigInt(750000), mgmtFee: BigInt(50000), mgmtItems: "수도", floorsTotal: 4, floor: "2층", approvalDate: null, direction: null, rooms: 1, baths: 1, moveIn: "즉시 입주", parking: "없음", minMonths: 1, maxPeople: 1, extraOk: false, penalty: BigInt(200000) },
    media: [{ cat: "room", file: "r2-1.jpg" }],
  },
  // 房产 (매매) — demo e1 (apt) / e4 (land). est.* free text is Korean; zh-CN translations in zhFields "est.<key>".
  {
    id: "seed_e1", sec: "estate", ptype: "apt", status: "approved", area: "nohyeong",
    ko: { title: "노형동 방 3개 아파트 매매", desc: "제주에서 장기 거주하거나 투자하기 좋은 방 3개 아파트입니다. 외국인 매입 절차와 조건은 공인중개사가 자세히 설명합니다.", tags: ["매매", "남향", "주차"] },
    zh: { title: "老衡洞 三居室公寓 出售", desc: "适合长期在济州生活或投资的三居室。外国人购买韩国房产的手续和条件由持证中介详细说明。", tags: ["出售", "南向", "停车位"] },
    zhFields: { addr: "济州市 老衡洞（示例）", mgmtItems: "公共电费、清洁、保安", floor: "12楼", moveIn: "协商", parking: "每户1辆", "est.nearby": "约5亿~6亿韩元（示例）" },
    est: { km: 1.2, min: 5, nearby: "5억~6억 원 (예시)" },
    legal: { addr: "제주시 노형동 (예시)", areaM2: "84", objType: "APT", dealType: "SALE", sale: BigInt(550_000_000), mgmtFee: BigInt(180_000), mgmtItems: "공용 전기, 청소, 경비", floorsTotal: 15, floor: "12층", approvalDate: new Date("2010-06-30"), direction: "S", rooms: 3, baths: 2, moveIn: "협의", parking: "세대당 1대" },
    media: [{ cat: "main", file: "p1.mp4" }, { cat: "room", file: "p1-1.jpg" }, { cat: "living", file: "p1-2.jpg" }, { cat: "mapWide", file: "map-wide.jpg" }],
  },
  {
    id: "seed_e2", sec: "estate", ptype: "land", status: "approved", area: "other",
    ko: { title: "제주시 외곽 농지 매매", desc: "전망이 트인 농지로 시내에서 차로 약 20분 거리입니다 (예시).", tags: ["토지", "전망"] },
    zh: { title: "济州市郊 农地 出售", desc: "视野开阔的农地，离市区车程约 20 分钟（示例）。", tags: ["土地", "视野开阔"] },
    zhFields: { addr: "济州市（示例地番）", "est.lot": "示例 123-4（1笔）", "est.zoning": "自然绿地地域（示例）" },
    est: { lot: "예시 123-4 (1필지)", zoning: "자연녹지지역 (예시)", km: 12, min: 20 },
    legal: { addr: "제주시 (예시 지번)", areaM2: "1650", objType: "LAND", dealType: "SALE", sale: BigInt(800_000_000) },
    media: [{ cat: "main", file: "l1.mp4" }, { cat: "exterior", file: "l1-1.jpg" }, { cat: "mapWide", file: "map-wide.jpg" }, { cat: "mapDetail", file: "map-detail.jpg" }],
  },
  {
    // earlier listing of seed_r1's unit by ANOTHER office, approved last year and now hidden (unit history / import demo)
    id: "seed_r1_prev", office: OFFICE2_ID, property: "seed_prop_r1", status: "hidden", approvedDaysAgo: 400, area: "nohyeong",
    ko: { title: "노형동 풀옵션 원룸(분리형)", desc: "조용한 분리형 원룸입니다. 침실과 거실이 분리되어 있고 주방에서 요리할 수 있습니다. 1층에 편의점이 있고 드림타워까지 걸어서 약 8분입니다.", tags: ["드림타워 도보 8분", "취사 가능", "세탁기"] },
    zh: { title: "老衡洞 精装一居室", desc: "安静的精装一居室，卧室和客厅分开，厨房可做饭。楼下有便利店，步行到梦想大厦约 8 分钟。", tags: ["步行8分钟到梦想大厦", "可做饭", "洗衣机"] },
    zhFields: { addr: "济州市 老衡洞（示例）", mgmtItems: "水费、网络", floor: "6楼", moveIn: "随时", parking: "1辆" },
    legal: { addr: "제주시 노형동 (예시)", areaM2: "33", objType: "MULTI_HOUSEHOLD", dealType: "MONTHLY", deposit: BigInt(1000000), rent: BigInt(800000), mgmtFee: BigInt(70000), mgmtItems: "수도, 인터넷", floorsTotal: 8, floor: "6층", approvalDate: new Date("2016-05-20"), direction: "S", rooms: 1, baths: 1, moveIn: "즉시 입주", parking: "1대", minMonths: 1, maxPeople: 2, extraOk: true, extraFee: BigInt(150000), penalty: BigInt(300000) },
    media: [{ cat: "main", file: "r1.mp4" }, { cat: "room", file: "r1-1.jpg" }, { cat: "living", file: "r1-2.jpg" }, { cat: "defects", file: "r1-3.jpg", lv: "minor", note: "窗框有轻微划痕" }],
  },
];

async function upsertStaff(email: string, role: "ADMIN" | "BROKER" | "INTERPRETER" | "STORE" | "SELLER" | "AGENCY" | "ADVERTISER", name: string, links: { officeId?: string; storeId?: string; agencyId?: string; partnerId?: string } = {}, passwordHash: string, phone: string | null = null) {
  return db.user.upsert({
    where: { email },
    create: { email, role, name, passwordHash, phone, ...links },
    update: { role, name, passwordHash, status: "ACTIVE", failedAttempts: 0, lockedUntil: null, phone, ...links },
  });
}

async function main() {
  const settingsCount = await db.setting.count();
  if (settingsCount === 0) throw new Error("settings table is empty — run `npm run db:migrate` first (initial_settings migration).");
  if ((await db.feeRuleVersion.count()) === 0) throw new Error("fee_rule_versions is empty — run `npm run db:migrate` first (revenue_split_flexible migration).");

  const pwHash = await hash(DEV_PASSWORD);
  const pinHash = await hash(DEV_PIN);

  // Office raw values are Korean (official/legal text, as brokers type them); zh-CN translation published below.
  const office = { name: "드림 공인중개사사무소 (예시)", addr: "제주시 노형동 (예시 주소)", tel: "064-000-0000", regNo: "50110-2026-00000", brokerName: "김예시" };
  await db.brokerOffice.upsert({ where: { id: OFFICE_ID }, create: { id: OFFICE_ID, ...office }, update: office });
  // QR stores: code (S0001…) comes from store_code_seq on first creation and is kept on re-seed (immutable).
  const STORES = [
    { id: STORE_ID, nameZh: "示例便利店", name: "示例 便利店 (개발용)", addr: "제주시 노형동 (예시)", ownerName: "홍길동", phone: "010-0000-0000", bankName: "예시은행", bankAccount: "000-0000-0000", accountHolder: "홍길동", bizRegNo: "000-00-00000", industry: "편의점", memo: "seed", status: "ACTIVE" as const, photo: "a1-1.jpg" },
    { id: STORE2_ID, nameZh: "老衡咖啡（示例）", name: "노형 카페 (예시)", addr: "제주시 노형동 (예시)", ownerName: "김카페", phone: "010-0000-0002", bankName: "예시은행", bankAccount: "000-0000-0002", accountHolder: "김카페", bizRegNo: "000-00-00002", industry: "카페", memo: "seed", status: "ACTIVE" as const, photo: "a2-1.jpg" },
    { id: STORE3_ID, nameZh: "", name: "연동 마트 (예시·휴업)", addr: "제주시 연동 (예시)", ownerName: "박마트", phone: "010-0000-0003", bankName: "예시은행", bankAccount: "000-0000-0003", accountHolder: "박마트", bizRegNo: "000-00-00003", industry: "마트", memo: "seed: SUSPENDED → 스캔 기록·매장 선택에서 제외", status: "SUSPENDED" as const, photo: "p1-1.jpg" },
  ];
  for (const st of STORES) {
    const { photo, ...data } = st;
    const ext = path.extname(photo).slice(1);
    const key = `stores/${st.id}/photo-seed.${ext}`;
    const dest = path.join(STORAGE, key);
    await mkdir(path.dirname(dest), { recursive: true });
    await copyFile(path.join(DEMO_MEDIA, photo), dest);
    const thumb = await makePhotoThumb(new Uint8Array(await readFile(dest)), ext);
    const thumbKey = thumb ? `stores/${st.id}/thumb-seed.jpg` : null;
    if (thumb && thumbKey) await writeFile(path.join(STORAGE, thumbKey), thumb);
    const exists = await db.store.findUnique({ where: { id: st.id }, select: { id: true } });
    if (exists) await db.store.update({ where: { id: st.id }, data: { ...data, photoKey: key, photoThumbKey: thumbKey } });
    else await db.store.create({ data: { ...data, code: await nextStoreCode(db), photoKey: key, photoThumbKey: thumbKey } });
  }

  // phones are fake 010-0000-xxxx numbers so KAKAO outbox rows are created (dev outbox writes files, nothing is sent)
  const admin = await upsertStaff("admin@m15.local", "ADMIN", "운영자(개발)", {}, pwHash, "010-0000-1001");
  const officeZh = { name: "梦想公认中介事务所（示例）", addr: "济州市 老衡洞（示例地址）", brokerName: "金例示", source: "human" as const, reviewStatus: "published" as const, reviewedBy: admin.id, reviewedAt: new Date(), sourceChangedAt: null };
  await db.officeI18n.upsert({ where: { officeId_lang: { officeId: OFFICE_ID, lang: "zh_CN" } }, create: { officeId: OFFICE_ID, lang: "zh_CN", ...officeZh }, update: officeZh });
  const broker1 = await upsertStaff("broker1@m15.local", "BROKER", "중개사 대표(개발)", { officeId: OFFICE_ID }, pwHash, "010-0000-2001");
  // second office (unit-history demo: seed_r1_prev). No zh-CN office translation (its listing is hidden).
  const office2 = { name: "한라 공인중개사사무소 (예시)", addr: "제주시 연동 (예시 주소)", tel: "064-000-0002", regNo: "50110-2026-00002", brokerName: "박예시" };
  await db.brokerOffice.upsert({ where: { id: OFFICE2_ID }, create: { id: OFFICE2_ID, ...office2 }, update: office2 });
  await upsertStaff("broker3@m15.local", "BROKER", "다른 사무소 중개사(개발)", { officeId: OFFICE2_ID }, pwHash, "010-0000-2003");
  await upsertStaff("broker2@m15.local", "BROKER", "중개사 직원(개발)", { officeId: OFFICE_ID }, pwHash);
  const interp1 = await upsertStaff("interp1@m15.local", "INTERPRETER", "통역원1(개발)", {}, pwHash, "010-0000-3001");
  const interp2 = await upsertStaff("interp2@m15.local", "INTERPRETER", "통역원2(개발)", {}, pwHash);
  await upsertStaff("store1@m15.local", "STORE", "매장 사장님(개발)", { storeId: STORE_ID }, pwHash);
  await upsertStaff("store2@m15.local", "STORE", "카페 사장님(개발)", { storeId: STORE2_ID }, pwHash);
  const customer = await db.user.upsert({
    where: { wechatId: "demo_wechat_01" },
    create: { role: "CUSTOMER", wechatId: "demo_wechat_01", nickname: "小王(dev)", pinHash },
    update: { pinHash, mustChangePin: false, status: "ACTIVE", failedAttempts: 0, lockedUntil: null },
  });

  // Revenue-split rules (party types, fee rule v1 incl. the EXAMPLE Jeju bracket row, commerce templates) are DATA
  // inserted by the `revenue_split_flexible` migration; the owner's rate sheet (2026-12-05) is the next version, inserted
  // by the `w4_settlement_engine` migration — not by this seed.

  // W3 content (shop items incl. seller1's, agency tours / travel products, partner pages) — prisma/seed-content.ts
  const seller1 = await upsertStaff("seller1@m15.local", "SELLER", "중고 판매자(개발)", {}, pwHash, "010-0000-4001");
  await seedContent(db, { adminId: admin.id, seller1Id: seller1.id, pwHash, upsertStaff, storage: STORAGE, demoMedia: DEMO_MEDIA });

  // Listings (replace seed rows). 물건 번호 of an existing seed listing is kept; new ones take the next sequence value.
  const seedIds = LISTINGS.map((l) => l.id);
  const prevNo = new Map((await db.listing.findMany({ where: { id: { in: seedIds } }, select: { id: true, listingNo: true } })).map((r) => [r.id, r.listingNo]));
  // contract submissions reference listings (RESTRICT); raw assets cascade with the listing (files under storage/raw are left)
  await db.contractSubmission.deleteMany({ where: { listingId: { in: seedIds } } });
  await db.listing.deleteMany({ where: { id: { in: seedIds } } });
  for (const [id, p] of Object.entries(SEED_PROPERTIES)) {
    const clean = cleanPropertyInput(p);
    const keys = propertyKeys(clean);
    const exists = await db.property.findUnique({ where: { id }, select: { id: true } });
    if (exists) await db.property.update({ where: { id }, data: { sido: clean.sido, sigungu: clean.sigungu, addrBase: clean.addrBase, buildingName: clean.buildingName, dong: clean.dong, ho: clean.ho } });
    else await db.property.create({ data: { id, ...clean, normalizedKey: keys.normalizedKey, buildingKey: keys.buildingKey, createdBy: broker1.id } });
  }
  const now = Date.now();
  for (const [i, s] of LISTINGS.entries()) {
    const approved = s.status === "approved" || s.status === "hidden";
    const approvedAt = s.approvedDaysAgo ? new Date(now - s.approvedDaysAgo * 86_400_000) : new Date(now - i * 60_000);
    await db.listing.create({
      data: {
        ...s.legal, id: s.id, listingNo: prevNo.get(s.id) ?? (await nextListingNo(db, s.sec ?? "rent")), sec: s.sec ?? "rent", ptype: s.ptype ?? null, est: s.est ?? undefined,
        ...(SAMPLE_COORDS[s.id] ?? {}),
        area: s.area, officeId: s.office ?? OFFICE_ID, status: s.status, createdBy: broker1.id, updatedBy: broker1.id, propertyId: s.property ?? null,
        submittedAt: new Date((s.approvedDaysAgo ? approvedAt.getTime() : now) - 86_400_000), approvedAt: approved ? approvedAt : null, approvedBy: approved ? admin.id : null,
        firstApprovedAt: approved ? approvedAt : null, hiddenAt: s.status === "hidden" ? new Date(now - 30 * 86_400_000) : null,
        createdAt: s.approvedDaysAgo ? new Date(approvedAt.getTime() - 2 * 86_400_000) : undefined,
      },
    });
    // ko = broker's original (source=original, stays draft — public ko shows it once the listing is approved)
    await db.listingI18n.create({ data: { listingId: s.id, lang: "ko", ...s.ko, source: "original", reviewStatus: "draft", updatedBy: broker1.id } });
    await db.listingI18n.create({
      data: {
        listingId: s.id, lang: "zh_CN", ...s.zh, fields: s.zhFields, source: "human",
        // the translations were made from these Korean values (per-field staleness)
        fieldSources: fieldSourcesFor({ sec: s.sec ?? "rent", ptype: s.ptype ?? null, legal: s.legal as never, est: s.est ?? {} }, Object.keys(s.zhFields)),
        reviewStatus: approved ? "published" : "draft", reviewedBy: approved ? admin.id : null, reviewedAt: approved ? new Date() : null,
      },
    });
    const sortByCat: Record<string, number> = {};
    for (const [k, m] of s.media.entries()) {
      const ext = path.extname(m.file).slice(1);
      const mediaId = `${s.id}_m${k}`;
      const key = `listings/${s.id}/${mediaId}.${ext}`;
      const dest = path.join(STORAGE, key);
      await mkdir(path.dirname(dest), { recursive: true });
      await copyFile(path.join(DEMO_MEDIA, m.file), dest);
      const probe = await probeFile(dest);
      const { size } = await stat(dest);
      const sort = (sortByCat[m.cat] = (sortByCat[m.cat] ?? -1) + 1);
      await db.media.create({
        data: {
          id: mediaId, listingId: s.id, ownerType: "LISTING", ownerId: s.id, category: m.cat, kind: ext === "mp4" ? "video" : "photo",
          storageKey: key, mime: ext === "mp4" ? "video/mp4" : "image/jpeg", sizeBytes: size,
          durationSec: ext === "mp4" && probe?.durationSec != null ? Math.ceil(probe.durationSec) : null,
          width: probe?.width ?? null, height: probe?.height ?? null, processStatus: "ready",
          defectLevel: m.lv ?? null, noteZh: m.note ?? null, sort, uploadedBy: broker1.id,
        },
      });
    }
  }

  // the latest approved listing is the unit's own record (re-listing suggests it first)
  for (const l of LISTINGS) if (l.property && l.status === "approved") await db.property.update({ where: { id: l.property }, data: { masterListingId: l.id } });

  // One inquiry on seed_r1, attributed to seed_store_1 (single QR scan → AUTO_SINGLE), interpreter assigned, consult
  // started. Used to exercise the contract-submission flow (POST /api/inquiries/seed_inq_1/contract-submission).
  const inquiry = {
    kind: "RENT" as const, targetType: "listing", targetId: "seed_r1", userId: customer.id, wechatId: "demo_wechat_01", name: "小王(dev)",
    checkIn: new Date("2026-12-15"), checkOut: new Date("2027-03-15"), people: 1, note: "seed inquiry", lang: "zh_CN" as const,
    status: "CONTACTED" as const, consultedAt: new Date(now - 3_600_000), contractedAt: null, paidAt: null, closedAt: null,
    deposit: null, monthlyRent: null, contractAmount: null,
    officeId: OFFICE_ID, interpreterId: interp1.id, storeId: STORE_ID, attributionMethod: "AUTO_SINGLE" as const, candidateStoreIds: [STORE_ID],
    consentAt: new Date(now - 7_200_000), consentVersion: "2026-12-v1", firstResponseAt: new Date(now - 7_000_000), reminderSentAt: null,
  };
  await db.inquiry.upsert({ where: { id: INQUIRY_ID }, create: { id: INQUIRY_ID, ...inquiry }, update: inquiry });
  if (!(await db.inquiryAttributionChange.count({ where: { inquiryId: INQUIRY_ID } })))
    await db.inquiryAttributionChange.create({ data: { inquiryId: INQUIRY_ID, fromStoreId: null, toStoreId: STORE_ID, method: "AUTO_SINGLE", reason: "제출 시 귀속 (후보 1곳) — seed", at: new Date(now - 7_200_000) } });
  if (!(await db.inquiryAssignment.count({ where: { inquiryId: INQUIRY_ID } })))
    await db.inquiryAssignment.create({ data: { inquiryId: INQUIRY_ID, fromInterpreterId: null, toInterpreterId: interp1.id, changedBy: admin.id, note: "seed", at: new Date(now - 7_100_000) } });

  // QR scans: the demo customer's browser scanned S0001 and S0002 (→ the inquiry form asks to choose), and once the
  // suspended S0003 (ignored). A few anonymous visitors for the store dashboards.
  const visitors = [DEMO_VISITOR, "v00000000000000000000000000000a01", "v00000000000000000000000000000a02", "v00000000000000000000000000000a03"];
  for (const v of visitors)
    await db.visitor.upsert({ where: { id: v }, create: { id: v, userId: v === DEMO_VISITOR ? customer.id : null }, update: { userId: v === DEMO_VISITOR ? customer.id : null } });
  const scan = (id: string, storeId: string, visitorId: string, minutesAgo: number) => ({
    id, storeId, visitorId, userId: visitorId === DEMO_VISITOR ? customer.id : null, scannedAt: new Date(now - minutesAgo * 60_000), ua: "seed",
  });
  await db.scan.createMany({
    skipDuplicates: true,
    data: [
      scan("seed_scan_1", STORE_ID, DEMO_VISITOR, 3 * 24 * 60), scan("seed_scan_2", STORE2_ID, DEMO_VISITOR, 24 * 60), scan("seed_scan_3", STORE3_ID, DEMO_VISITOR, 60),
      scan("seed_scan_4", STORE_ID, visitors[1]!, 5 * 60), scan("seed_scan_5", STORE_ID, visitors[2]!, 4 * 60), scan("seed_scan_6", STORE2_ID, visitors[3]!, 2 * 60),
    ],
  });

  // More inquiries in various states (created once; attribution / assignment history is append-only, so re-seeding
  // does not reset them — drop the database to start over).
  const consent = { consentAt: new Date(now), consentVersion: "2026-12-v1" };
  const more = [
    {
      id: "seed_inq_2", kind: "RENT" as const, targetType: "listing", targetId: "seed_r2", visitorId: visitors[3]!, wechatId: "wx_overdue_02", name: "李先生",
      checkIn: new Date("2027-01-05"), checkOut: new Date("2027-03-02"), stayDays: 56, stayMonths: 2, people: 1, note: "想看房", status: "NEW" as const,
      officeId: OFFICE_ID, storeId: STORE2_ID, attributionMethod: "CUSTOMER_CHOICE" as const, candidateStoreIds: [STORE2_ID, STORE_ID], createdAt: new Date(now - 40 * 60_000),
      history: [{ to: "NEW" as const, minutesAgo: 40 }], assign: null,
    },
    {
      id: "seed_inq_3", kind: "RENT" as const, targetType: "listing", targetId: "seed_r3", visitorId: visitors[1]!, wechatId: "wx_new_03", name: "",
      checkIn: new Date("2027-01-10"), checkOut: new Date("2027-04-04"), stayDays: 84, stayMonths: 3, people: 2, note: "", status: "NEW" as const,
      officeId: OFFICE_ID, storeId: STORE_ID, attributionMethod: "AUTO_SINGLE" as const, candidateStoreIds: [STORE_ID], createdAt: new Date(now - 5 * 60_000),
      history: [{ to: "NEW" as const, minutesAgo: 5 }], assign: interp2.id,
    },
    {
      id: "seed_inq_4", kind: "ASK" as const, targetType: null, targetId: null, visitorId: null, wechatId: "wx_ask_04", name: "王女士",
      checkIn: null, checkOut: null, stayDays: null, stayMonths: null, people: null, note: "想咨询济州买房流程", status: "CLOSED" as const,
      officeId: null, storeId: null, attributionMethod: "NONE" as const, candidateStoreIds: [], createdAt: new Date(now - 2 * 24 * 60 * 60_000),
      firstResponseAt: new Date(now - 2 * 24 * 60 * 60_000 + 10 * 60_000), closedAt: new Date(now - 24 * 60 * 60_000),
      history: [{ to: "NEW" as const, minutesAgo: 2 * 24 * 60 }, { to: "CONTACTED" as const, minutesAgo: 2 * 24 * 60 - 10 }, { to: "CLOSED" as const, minutesAgo: 24 * 60 }], assign: null,
    },
    {
      id: "seed_inq_5", kind: "RENT" as const, targetType: "listing", targetId: "seed_r1", visitorId: DEMO_VISITOR, userId: customer.id, wechatId: "demo_wechat_01", name: "小王(dev)",
      checkIn: new Date("2027-02-01"), checkOut: new Date("2027-04-26"), stayDays: 84, stayMonths: 3, people: 3, overPeople: true, note: "三个人可以吗？", status: "CONTACTED" as const,
      officeId: OFFICE_ID, storeId: STORE2_ID, attributionMethod: "CUSTOMER_CHOICE" as const, candidateStoreIds: [STORE2_ID, STORE_ID], createdAt: new Date(now - 3 * 60 * 60_000),
      firstResponseAt: new Date(now - 3 * 60 * 60_000 + 8 * 60_000), consultedAt: new Date(now - 2 * 60 * 60_000),
      history: [{ to: "NEW" as const, minutesAgo: 180 }, { to: "CONTACTED" as const, minutesAgo: 172 }], assign: interp1.id,
    },
  ];
  for (const m of more) {
    if (await db.inquiry.findUnique({ where: { id: m.id }, select: { id: true } })) continue;
    const { history, assign, ...data } = m;
    await db.inquiry.create({ data: { ...data, ...consent, consentAt: data.createdAt, lang: "zh_CN", interpreterId: assign } });
    let prev: "NEW" | "CONTACTED" | "CLOSED" | null = null;
    for (const h of history) {
      await db.inquiryStatusHistory.create({ data: { inquiryId: m.id, from: prev, to: h.to, changedBy: prev ? admin.id : null, note: prev ? "seed" : "고객 제출", at: new Date(now - h.minutesAgo * 60_000) } });
      prev = h.to;
    }
    await db.inquiryAttributionChange.create({ data: { inquiryId: m.id, fromStoreId: null, toStoreId: m.storeId, method: m.attributionMethod, reason: `제출 시 귀속 (후보 ${m.candidateStoreIds.length}곳) — seed`, at: m.createdAt } });
    if (assign) await db.inquiryAssignment.create({ data: { inquiryId: m.id, fromInterpreterId: null, toInterpreterId: assign, changedBy: admin.id, note: "seed", at: new Date(m.createdAt.getTime() + 60_000) } });
  }

  if (await db.contract.findUnique({ where: { currentForInquiryId: INQUIRY_ID } }))
    console.warn(`note: ${INQUIRY_ID} already has a contract (snapshot is immutable) — confirming a new submission supersedes it with a new contract row`);

  console.log(`Seeded: staff users + 1 customer, office ${OFFICE_ID}, stores ${STORES.map((x) => x.id).join("/")}, W3 content (shop / tours / travel / partners), ${LISTINGS.length} listings, inquiries seed_inq_1..5, media → ${STORAGE}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
