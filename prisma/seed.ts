/**
 * DEV-ONLY seed. Refuses to run when NODE_ENV=production.
 * Accounts: see prisma/SEED_ACCOUNTS.md. Re-runnable (seed rows have fixed ids and are replaced).
 *
 * Run: npm run db:seed   (after npm run db:migrate)
 */
import "dotenv/config";
import { copyFile, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { hash } from "@node-rs/argon2";
import { PrismaClient, type Prisma } from "../src/server/db/generated/client";
import { probeFile } from "../src/server/media/probe";
import { initProductFeeSplitFromTemplate } from "../src/server/settlement/product-fee-splits";
import { nextListingNo } from "../src/server/listings/number";

if (process.env.NODE_ENV === "production") {
  console.error("Refusing to seed: NODE_ENV=production. The seed is for local development only.");
  process.exit(1);
}

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
const ROOT = path.resolve(__dirname, "..");
const DEMO_MEDIA = path.join(ROOT, "demo", "media");
const STORAGE = path.resolve(ROOT, process.env.STORAGE_DIR ?? "./storage");

const DEV_PASSWORD = "m15-dev-2026!";
const DEV_PIN = "2580";

const OFFICE_ID = "seed_office_1";
const STORE_ID = "seed_store_1";
const SHOP_ITEM_ID = "seed_shop_1";
const INQUIRY_ID = "seed_inq_1";

type Cat = "main" | "room" | "living" | "view" | "items" | "defects" | "exterior" | "mapWide";
type SeedMedia = { cat: Cat; file: string; lv?: "severe" | "moderate" | "minor"; note?: string };

interface SeedListing {
  id: string;
  status: "approved" | "pending";
  area: "nohyeong" | "yeon" | "other";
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
const LISTINGS: SeedListing[] = [
  {
    id: "seed_r1", status: "approved", area: "nohyeong",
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
    id: "seed_r2", status: "approved", area: "nohyeong",
    ko: { title: "노형동 조용한 원룸", desc: "혼자 살기 좋은 원룸으로 욕실이 따로 있고 드림타워와 가장 가깝습니다. 주변에 식당과 마트가 많습니다.", tags: ["드림타워 도보 6분", "개별 욕실"] },
    zh: { title: "老衡洞 安静单间", desc: "一个人住刚刚好的单间，独立卫浴，离梦想大厦最近。附近餐厅和超市多。", tags: ["步行6分钟到梦想大厦", "独立卫浴"] },
    zhFields: { addr: "济州市 老衡洞（示例）", mgmtItems: "水费", floor: "3楼", moveIn: "随时", parking: "无" },
    legal: { addr: "제주시 노형동 (예시)", areaM2: "20", objType: "MULTI_HOUSEHOLD", dealType: "MONTHLY", deposit: BigInt(500000), rent: BigInt(650000), mgmtFee: BigInt(50000), mgmtItems: "수도", floorsTotal: 5, floor: "3층", approvalDate: new Date("2012-09-01"), direction: "E", rooms: 1, baths: 1, moveIn: "즉시 입주", parking: "없음", minMonths: 1, maxPeople: 1, extraOk: false, extraFee: null, penalty: BigInt(200000) },
    media: [{ cat: "main", file: "r2.mp4" }, { cat: "room", file: "r2-1.jpg" }, { cat: "living", file: "r2-2.jpg" }, { cat: "view", file: "r2-3.jpg" }, { cat: "items", file: "r2-2.jpg" }],
  },
  {
    id: "seed_r3", status: "approved", area: "yeon",
    ko: { title: "연동 투룸 아파트", desc: "친구나 가족이 함께 살기 좋은 투룸입니다. 방 2개와 거실, 엘리베이터가 있습니다. 연동 상권에 식당이 많습니다.", tags: ["2~3인 적합", "엘리베이터", "취사 가능"] },
    zh: { title: "莲洞 两居室公寓", desc: "朋友或家人一起住的两居室，两间卧室加客厅，带电梯。莲洞商圈餐厅多。", tags: ["适合2–3人", "有电梯", "可做饭"] },
    zhFields: { addr: "济州市 莲洞（示例）", mgmtItems: "水费、网络、公共电费", floor: "9楼", moveIn: "12月10日起", parking: "1辆" },
    legal: { addr: "제주시 연동 (예시)", areaM2: "52", objType: "MULTIPLEX", dealType: "MONTHLY", deposit: BigInt(1500000), rent: BigInt(1100000), mgmtFee: BigInt(90000), mgmtItems: "수도, 인터넷, 공용 전기", floorsTotal: 10, floor: "9층", approvalDate: new Date("2018-03-15"), direction: "SW", rooms: 2, baths: 1, moveIn: "12월 10일부터", parking: "1대", minMonths: 1, maxPeople: 3, extraOk: true, extraFee: BigInt(100000), penalty: BigInt(300000) },
    media: [{ cat: "main", file: "r3.mp4" }, { cat: "room", file: "r3-1.jpg" }, { cat: "living", file: "r3-2.jpg" }, { cat: "view", file: "r3-3.jpg" }, { cat: "items", file: "r3-2.jpg" }],
  },
  {
    id: "seed_r4", status: "approved", area: "other",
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
];

async function upsertStaff(email: string, role: "ADMIN" | "BROKER" | "INTERPRETER" | "STORE" | "SELLER", name: string, links: { officeId?: string; storeId?: string } = {}, passwordHash: string) {
  return db.user.upsert({
    where: { email },
    create: { email, role, name, passwordHash, ...links },
    update: { role, name, passwordHash, status: "ACTIVE", failedAttempts: 0, lockedUntil: null, ...links },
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
  await db.store.upsert({
    where: { id: STORE_ID },
    create: { id: STORE_ID, code: "S0001", name: "示例 便利店 (개발용)", addr: "제주시 노형동 (예시)", ownerName: "홍길동", phone: "010-0000-0000", bankName: "예시은행", bankAccount: "000-0000-0000", accountHolder: "홍길동", bizRegNo: "000-00-00000", industry: "편의점", memo: "seed" },
    update: {},
  });

  const admin = await upsertStaff("admin@m15.local", "ADMIN", "운영자(개발)", {}, pwHash);
  const officeZh = { name: "梦想公认中介事务所（示例）", addr: "济州市 老衡洞（示例地址）", brokerName: "金例示", source: "human" as const, reviewStatus: "published" as const, reviewedBy: admin.id, reviewedAt: new Date(), sourceChangedAt: null };
  await db.officeI18n.upsert({ where: { officeId_lang: { officeId: OFFICE_ID, lang: "zh_CN" } }, create: { officeId: OFFICE_ID, lang: "zh_CN", ...officeZh }, update: officeZh });
  const broker1 = await upsertStaff("broker1@m15.local", "BROKER", "중개사 대표(개발)", { officeId: OFFICE_ID }, pwHash);
  await upsertStaff("broker2@m15.local", "BROKER", "중개사 직원(개발)", { officeId: OFFICE_ID }, pwHash);
  const interp1 = await upsertStaff("interp1@m15.local", "INTERPRETER", "통역원1(개발)", {}, pwHash);
  await upsertStaff("interp2@m15.local", "INTERPRETER", "통역원2(개발)", {}, pwHash);
  await upsertStaff("store1@m15.local", "STORE", "매장 사장님(개발)", { storeId: STORE_ID }, pwHash);
  const customer = await db.user.upsert({
    where: { wechatId: "demo_wechat_01" },
    create: { role: "CUSTOMER", wechatId: "demo_wechat_01", nickname: "小王(dev)", pinHash },
    update: { pinHash, status: "ACTIVE", failedAttempts: 0, lockedUntil: null },
  });

  // Revenue-split rules (party types, fee rule v1 incl. the EXAMPLE Jeju bracket row, commerce templates) are DATA
  // inserted by the `revenue_split_flexible` migration — not by this seed.

  // Example shop item (draft) owned by seller1 → its fee split v1 is copied from the SHOP template.
  const seller1 = await upsertStaff("seller1@m15.local", "SELLER", "중고 판매자(개발)", {}, pwHash);
  const shopItem = { cat: "living" as const, cond: "USED" as const, price: BigInt(120_000), defect: "모서리 긁힘 (예시)", sellerType: "SELLER" as const, sellerId: seller1.id, status: "draft" as const, createdBy: admin.id };
  await db.shopItem.upsert({ where: { id: SHOP_ITEM_ID }, create: { id: SHOP_ITEM_ID, ...shopItem }, update: shopItem });
  await db.$transaction((tx) => initProductFeeSplitFromTemplate(tx, "SHOP_ITEM", SHOP_ITEM_ID, { id: admin.id, role: "ADMIN" }));

  // Listings (replace seed rows). 물건 번호 of an existing seed listing is kept; new ones take the next sequence value.
  const seedIds = LISTINGS.map((l) => l.id);
  const prevNo = new Map((await db.listing.findMany({ where: { id: { in: seedIds } }, select: { id: true, listingNo: true } })).map((r) => [r.id, r.listingNo]));
  // contract submissions reference listings (RESTRICT); raw assets cascade with the listing (files under storage/raw are left)
  await db.contractSubmission.deleteMany({ where: { listingId: { in: seedIds } } });
  await db.listing.deleteMany({ where: { id: { in: seedIds } } });
  const now = Date.now();
  for (const [i, s] of LISTINGS.entries()) {
    const approved = s.status === "approved";
    await db.listing.create({
      data: {
        ...s.legal, id: s.id, listingNo: prevNo.get(s.id) ?? (await nextListingNo(db, "rent")), sec: "rent", area: s.area, officeId: OFFICE_ID, status: s.status, createdBy: broker1.id, updatedBy: broker1.id,
        submittedAt: new Date(now - 86_400_000), approvedAt: approved ? new Date(now - i * 60_000) : null, approvedBy: approved ? admin.id : null,
      },
    });
    // ko = broker's original (source=original, stays draft — public ko shows it once the listing is approved)
    await db.listingI18n.create({ data: { listingId: s.id, lang: "ko", ...s.ko, source: "original", reviewStatus: "draft", updatedBy: broker1.id } });
    await db.listingI18n.create({
      data: {
        listingId: s.id, lang: "zh_CN", ...s.zh, fields: s.zhFields, source: "human",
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
  if (await db.contract.findUnique({ where: { currentForInquiryId: INQUIRY_ID } }))
    console.warn(`note: ${INQUIRY_ID} already has a contract (snapshot is immutable) — confirming a new submission supersedes it with a new contract row`);

  console.log(`Seeded: 7 staff users + 1 customer, office ${OFFICE_ID}, store ${STORE_ID}, shop item ${SHOP_ITEM_ID}, ${LISTINGS.length} listings, inquiry ${INQUIRY_ID}, media → ${STORAGE}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
