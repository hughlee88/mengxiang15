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

type Cat = "main" | "room" | "living" | "view" | "items" | "defects" | "exterior" | "mapWide";
type SeedMedia = { cat: Cat; file: string; lv?: "severe" | "moderate" | "minor"; note?: string };

interface SeedListing {
  id: string;
  status: "approved" | "pending";
  area: "nohyeong" | "yeon" | "other";
  zh: { title: string; desc: string; tags: string[] };
  legal: Omit<Prisma.ListingUncheckedCreateInput, "sec" | "officeId" | "createdBy">;
  media: SeedMedia[];
}

// Derived from demo/index.html seeds r1–r4 (values kept as in the demo, incl. Chinese text fields).
const LISTINGS: SeedListing[] = [
  {
    id: "seed_r1", status: "approved", area: "nohyeong",
    zh: { title: "老衡洞 精装一居室", desc: "安静的精装一居室，卧室和客厅分开，厨房可做饭。楼下有便利店，步行到梦想大厦约 8 分钟。", tags: ["步行8分钟到梦想大厦", "可做饭", "洗衣机"] },
    legal: { addr: "济州市 老衡洞（示例）", areaM2: "33", objType: "MULTI_HOUSEHOLD", dealType: "MONTHLY", deposit: BigInt(1000000), rent: BigInt(850000), mgmtFee: BigInt(70000), mgmtItems: "水费、网络", floorsTotal: 8, floor: "6楼", approvalDate: new Date("2016-05-20"), direction: "S", rooms: 1, baths: 1, moveIn: "12月1日起", parking: "1辆", minMonths: 1, maxPeople: 2, extraOk: true, extraFee: BigInt(150000), penalty: BigInt(300000) },
    media: [
      { cat: "main", file: "r1.mp4" }, { cat: "room", file: "r1-1.jpg" }, { cat: "living", file: "r1-2.jpg" }, { cat: "view", file: "r1-3.jpg" }, { cat: "items", file: "r1-2.jpg" },
      { cat: "defects", file: "r1-3.jpg", lv: "minor", note: "窗框有轻微划痕" }, { cat: "defects", file: "r1-2.jpg", lv: "moderate", note: "沙发扶手有磨损" },
    ],
  },
  {
    id: "seed_r2", status: "approved", area: "nohyeong",
    zh: { title: "老衡洞 安静单间", desc: "一个人住刚刚好的单间，独立卫浴，离梦想大厦最近。附近餐厅和超市多。", tags: ["步行6分钟到梦想大厦", "独立卫浴"] },
    legal: { addr: "济州市 老衡洞（示例）", areaM2: "20", objType: "MULTI_HOUSEHOLD", dealType: "MONTHLY", deposit: BigInt(500000), rent: BigInt(650000), mgmtFee: BigInt(50000), mgmtItems: "水费", floorsTotal: 5, floor: "3楼", approvalDate: new Date("2012-09-01"), direction: "E", rooms: 1, baths: 1, moveIn: "随时", parking: "无", minMonths: 1, maxPeople: 1, extraOk: false, extraFee: null, penalty: BigInt(200000) },
    media: [{ cat: "main", file: "r2.mp4" }, { cat: "room", file: "r2-1.jpg" }, { cat: "living", file: "r2-2.jpg" }, { cat: "view", file: "r2-3.jpg" }, { cat: "items", file: "r2-2.jpg" }],
  },
  {
    id: "seed_r3", status: "approved", area: "yeon",
    zh: { title: "莲洞 两居室公寓", desc: "朋友或家人一起住的两居室，两间卧室加客厅，带电梯。莲洞商圈餐厅多。", tags: ["适合2–3人", "有电梯", "可做饭"] },
    legal: { addr: "济州市 莲洞（示例）", areaM2: "52", objType: "MULTIPLEX", dealType: "MONTHLY", deposit: BigInt(1500000), rent: BigInt(1100000), mgmtFee: BigInt(90000), mgmtItems: "水费、网络、公共电费", floorsTotal: 10, floor: "9楼", approvalDate: new Date("2018-03-15"), direction: "SW", rooms: 2, baths: 1, moveIn: "12月10日起", parking: "1辆", minMonths: 1, maxPeople: 3, extraOk: true, extraFee: BigInt(100000), penalty: BigInt(300000) },
    media: [{ cat: "main", file: "r3.mp4" }, { cat: "room", file: "r3-1.jpg" }, { cat: "living", file: "r3-2.jpg" }, { cat: "view", file: "r3-3.jpg" }, { cat: "items", file: "r3-2.jpg" }],
  },
  {
    id: "seed_r4", status: "approved", area: "other",
    zh: { title: "道头洞 阳光单间", desc: "朝南单间，白天阳光好。公交站在楼下，去机场和市区都方便。", tags: ["朝南", "近公交"] },
    legal: { addr: "济州市 道头洞（示例）", areaM2: "23", objType: "MULTI_HOUSEHOLD", dealType: "MONTHLY", deposit: BigInt(1000000), rent: BigInt(700000), mgmtFee: BigInt(60000), mgmtItems: "水费、网络", floorsTotal: 6, floor: "5楼", approvalDate: new Date("2015-11-02"), direction: "S", rooms: 1, baths: 1, moveIn: "随时", parking: "无", minMonths: 2, maxPeople: 1, extraOk: false, extraFee: null, penalty: BigInt(200000) },
    media: [{ cat: "main", file: "r4.mp4" }, { cat: "room", file: "r4-1.jpg" }, { cat: "living", file: "r4-2.jpg" }, { cat: "view", file: "r4-3.jpg" }, { cat: "items", file: "r4-2.jpg" }],
  },
  {
    // pending, missing legal fields (사용승인일, 방향) → approve must be blocked
    id: "seed_r5_pending", status: "pending", area: "yeon",
    zh: { title: "莲洞 新装修单间（审核中）", desc: "示例：缺少使用批准日和朝向，无法通过审核。", tags: ["示例"] },
    legal: { addr: "济州市 莲洞（示例）", areaM2: "25.5", objType: "MULTI_HOUSEHOLD", dealType: "MONTHLY", deposit: BigInt(1000000), rent: BigInt(750000), mgmtFee: BigInt(50000), mgmtItems: "水费", floorsTotal: 4, floor: "2楼", approvalDate: null, direction: null, rooms: 1, baths: 1, moveIn: "随时", parking: "无", minMonths: 1, maxPeople: 1, extraOk: false, penalty: BigInt(200000) },
    media: [{ cat: "room", file: "r2-1.jpg" }],
  },
];

async function upsertStaff(email: string, role: "ADMIN" | "BROKER" | "INTERPRETER" | "STORE", name: string, links: { officeId?: string; storeId?: string } = {}, passwordHash: string) {
  return db.user.upsert({
    where: { email },
    create: { email, role, name, passwordHash, ...links },
    update: { role, name, passwordHash, status: "ACTIVE", failedAttempts: 0, lockedUntil: null, ...links },
  });
}

async function main() {
  const settingsCount = await db.setting.count();
  if (settingsCount === 0) throw new Error("settings table is empty — run `npm run db:migrate` first (initial_settings migration).");

  const pwHash = await hash(DEV_PASSWORD);
  const pinHash = await hash(DEV_PIN);

  await db.brokerOffice.upsert({
    where: { id: OFFICE_ID },
    create: { id: OFFICE_ID, name: "示例公认中介事务所", addr: "济州市 老衡洞（示例地址）", tel: "064-000-0000", regNo: "示例-00000", brokerName: "示例 中介师" },
    update: {},
  });
  await db.store.upsert({
    where: { id: STORE_ID },
    create: { id: STORE_ID, code: "S0001", name: "示例 便利店 (개발용)", addr: "제주시 노형동 (예시)", ownerName: "홍길동", phone: "010-0000-0000", bankName: "예시은행", bankAccount: "000-0000-0000", accountHolder: "홍길동", bizRegNo: "000-00-00000", industry: "편의점", memo: "seed" },
    update: {},
  });

  const admin = await upsertStaff("admin@m15.local", "ADMIN", "운영자(개발)", {}, pwHash);
  const broker1 = await upsertStaff("broker1@m15.local", "BROKER", "중개사 대표(개발)", { officeId: OFFICE_ID }, pwHash);
  await upsertStaff("broker2@m15.local", "BROKER", "중개사 직원(개발)", { officeId: OFFICE_ID }, pwHash);
  await upsertStaff("interp1@m15.local", "INTERPRETER", "통역원1(개발)", {}, pwHash);
  await upsertStaff("interp2@m15.local", "INTERPRETER", "통역원2(개발)", {}, pwHash);
  await upsertStaff("store1@m15.local", "STORE", "매장 사장님(개발)", { storeId: STORE_ID }, pwHash);
  await db.user.upsert({
    where: { wechatId: "demo_wechat_01" },
    create: { role: "CUSTOMER", wechatId: "demo_wechat_01", nickname: "小王(dev)", pinHash },
    update: { pinHash, status: "ACTIVE", failedAttempts: 0, lockedUntil: null },
  });

  // Fee brackets — EXAMPLE ONLY.
  // TODO(owner): the full bracket table MUST be confirmed against 제주특별자치도 부동산 중개보수 등에 관한 조례
  // before settlement (W4). Only the HANDOFF 3.6 example row is seeded: 주택 임대차 5천만~1억 0.4%, 한도 30만 원.
  await db.feeBracket.deleteMany({ where: { tableVersion: 1, note: { startsWith: "seed:" } } });
  await db.feeBracket.create({
    data: {
      tableVersion: 1, effectiveFrom: new Date("2026-01-01T00:00:00Z"), propertyClass: "HOUSING", dealKind: "LEASE",
      minAmount: BigInt(50_000_000), maxAmount: BigInt(100_000_000), rateBp: 40, capAmount: BigInt(300_000),
      note: "seed: HANDOFF 3.6 example — confirm full table against the Jeju ordinance", createdBy: admin.id,
    },
  });

  // Listings (replace seed rows)
  await db.listing.deleteMany({ where: { id: { in: LISTINGS.map((l) => l.id) } } });
  const now = Date.now();
  for (const [i, s] of LISTINGS.entries()) {
    const approved = s.status === "approved";
    await db.listing.create({
      data: {
        ...s.legal, id: s.id, sec: "rent", area: s.area, officeId: OFFICE_ID, status: s.status, createdBy: broker1.id, updatedBy: broker1.id,
        submittedAt: new Date(now - 86_400_000), approvedAt: approved ? new Date(now - i * 60_000) : null, approvedBy: approved ? admin.id : null,
      },
    });
    await db.listingI18n.create({
      data: { listingId: s.id, lang: "zh_CN", ...s.zh, source: "human", reviewStatus: approved ? "published" : "draft", reviewedBy: approved ? admin.id : null, reviewedAt: approved ? new Date() : null },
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
  console.log(`Seeded: 6 staff users + 1 customer, office ${OFFICE_ID}, store ${STORE_ID}, ${LISTINGS.length} listings, media → ${STORAGE}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
