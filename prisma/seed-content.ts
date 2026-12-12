/**
 * DEV seed for W3 content (called from prisma/seed.ts). Re-runnable: rows have fixed ids and are updated; media rows
 * of the seed content are replaced; fee splits are created once (versions are immutable).
 *   - platform shop items (demo x1–x7) + seller1's items (seed_shop_1 draft, seed_shop_s2 pending)
 *   - agency `seed_agency_1` (agency1@m15.local): 2 tours + 2 travel products
 *   - partners `seed_partner_1` (advertiser1@m15.local) and `seed_partner_2` (advertiser2@m15.local)
 * Customer text: ko original + zh-CN published (approved items). Media copied from demo/media.
 */
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { PrismaClient } from "../src/server/db/generated/client";
import { probeFile } from "../src/server/media/probe";
import { makePhotoThumb } from "../src/server/media/thumb";
import { mediaPrefix } from "../src/server/media/keys";
import { initProductFeeSplitFromTemplate } from "../src/server/settlement/product-fee-splits";

type OwnerType = "SHOP_ITEM" | "TOUR" | "TRAVEL_PRODUCT" | "PARTNER";
type Text = { title: string; desc: string; tags?: string[]; extra?: Record<string, string> };
type SeedMedia = { cat: "photo" | "video" | "mapWide"; file: string };

interface Ctx {
  adminId: string;
  seller1Id: string;
  pwHash: string;
  upsertStaff: (email: string, role: "AGENCY" | "ADVERTISER", name: string, links: { agencyId?: string; partnerId?: string }, passwordHash: string, phone?: string | null) => Promise<{ id: string }>;
  storage: string;
  demoMedia: string;
}

const AGENCY_ID = "seed_agency_1";

async function upsertText(db: PrismaClient, ownerType: OwnerType, ownerId: string, ko: Text, zh: Text | null, published: boolean, by: string) {
  const koData = { title: ko.title, desc: ko.desc, tags: ko.tags ?? [], extra: ko.extra ?? {}, source: "original" as const, reviewStatus: "draft" as const, updatedBy: by, sourceChangedAt: null };
  await db.contentI18n.upsert({ where: { ownerType_ownerId_lang: { ownerType, ownerId, lang: "ko" } }, create: { ownerType, ownerId, lang: "ko", ...koData }, update: koData });
  if (!zh) return;
  const zhData = {
    title: zh.title, desc: zh.desc, tags: zh.tags ?? [], extra: zh.extra ?? {}, source: "human" as const, reviewStatus: published ? ("published" as const) : ("draft" as const),
    reviewedBy: published ? by : null, reviewedAt: published ? new Date() : null, sourceChangedAt: null, updatedBy: by,
  };
  await db.contentI18n.upsert({ where: { ownerType_ownerId_lang: { ownerType, ownerId, lang: "zh_CN" } }, create: { ownerType, ownerId, lang: "zh_CN", ...zhData }, update: zhData });
}

async function replaceMedia(db: PrismaClient, ctx: Ctx, ownerType: OwnerType, ownerId: string, media: SeedMedia[], by: string) {
  await db.media.deleteMany({ where: { ownerType, ownerId } });
  const sortByCat: Record<string, number> = {};
  for (const [k, m] of media.entries()) {
    const ext = path.extname(m.file).slice(1);
    const id = `${ownerId}_m${k}`;
    const prefix = mediaPrefix({ listingId: null, ownerType, ownerId });
    const key = `${prefix}/${id}.${ext}`;
    const dest = path.join(ctx.storage, key);
    await mkdir(path.dirname(dest), { recursive: true });
    await copyFile(path.join(ctx.demoMedia, m.file), dest);
    const video = ext === "mp4";
    const probe = await probeFile(dest);
    const { size } = await stat(dest);
    let thumbKey: string | null = null;
    if (!video) {
      const thumb = await makePhotoThumb(new Uint8Array(await readFile(dest)), ext);
      if (thumb) {
        thumbKey = `${prefix}/${id}-t.jpg`;
        await writeFile(path.join(ctx.storage, thumbKey), thumb);
      }
    }
    const sort = (sortByCat[m.cat] = (sortByCat[m.cat] ?? -1) + 1);
    await db.media.create({
      data: {
        id, listingId: null, ownerType, ownerId, category: m.cat, kind: video ? "video" : "photo", storageKey: key, thumbKey, mime: video ? "video/mp4" : "image/jpeg",
        sizeBytes: size, durationSec: video && probe?.durationSec != null ? Math.ceil(probe.durationSec) : null, width: probe?.width ?? null, height: probe?.height ?? null,
        // demo files are already small → ready (the media worker backfills video posters)
        processStatus: "ready", sort, uploadedBy: by,
      },
    });
  }
}

const approvedMeta = (adminId: string, i: number) => ({ submittedAt: new Date(Date.now() - 86_400_000), approvedAt: new Date(Date.now() - i * 60_000), approvedBy: adminId, rejectReason: null, hiddenAt: null });
const draftMeta = { submittedAt: null, approvedAt: null, approvedBy: null, rejectReason: null, hiddenAt: null };
const pendingMeta = { submittedAt: new Date(), approvedAt: null, approvedBy: null, rejectReason: null, hiddenAt: null };

interface ShopSeed {
  id: string;
  cat: "luxury" | "living" | "special";
  cond: "NEW" | "USED";
  price: number;
  seller: "PLATFORM" | "SELLER";
  status: "approved" | "draft" | "pending";
  authCertified?: boolean;
  ko: Text;
  zh: Text;
  media: SeedMedia[];
}

// demo x1–x7 (platform) + seller1's items
const SHOP: ShopSeed[] = [
  { id: "seed_shop_x1", cat: "luxury", cond: "NEW", price: 1_800_000, seller: "PLATFORM", status: "approved", authCertified: true,
    ko: { title: "클래식 핸드백 (예시)", desc: "정품 감정서가 있는 새 상품입니다." }, zh: { title: "经典款手提包（示例）", desc: "附正品鉴定证书，全新未使用。" },
    media: [{ cat: "photo", file: "s5.jpg" }, { cat: "video", file: "s5.mp4" }] },
  { id: "seed_shop_x2", cat: "luxury", cond: "USED", price: 2_300_000, seller: "PLATFORM", status: "approved", authCertified: true,
    ko: { title: "기계식 손목시계 (예시)", desc: "정품 감정서가 있습니다.", extra: { defect: "시곗줄에 사용 흔적, 다이얼 긁힘 없음" } },
    zh: { title: "机械手表（示例）", desc: "附正品鉴定证书。", extra: { defect: "表带有使用痕迹，表盘无划痕" } }, media: [{ cat: "photo", file: "s6.jpg" }] },
  { id: "seed_shop_x3", cat: "living", cond: "USED", price: 40_000, seller: "PLATFORM", status: "approved",
    ko: { title: "28인치 여행가방", desc: "바퀴가 부드럽습니다. 노형동에서 픽업 가능.", extra: { defect: "겉면에 가벼운 긁힘" } },
    zh: { title: "28寸行李箱", desc: "轮子顺滑，可在老衡洞取货。", extra: { defect: "外壳有轻微擦痕" } }, media: [{ cat: "photo", file: "s1.jpg" }] },
  { id: "seed_shop_x4", cat: "living", cond: "USED", price: 25_000, seller: "PLATFORM", status: "approved",
    ko: { title: "3인용 전기밥솥", desc: "90% 새것, 월세방에서 요리하기 좋습니다.", extra: { defect: "없음" } },
    zh: { title: "电饭煲 3人份", desc: "九成新，适合月租房自己做饭。", extra: { defect: "无" } }, media: [{ cat: "photo", file: "s2.jpg" }] },
  { id: "seed_shop_x5", cat: "living", cond: "NEW", price: 18_000, seller: "PLATFORM", status: "approved",
    ko: { title: "눈 보호 스탠드", desc: "새 상품 미개봉, 밝기 조절 가능." }, zh: { title: "护眼台灯", desc: "全新未拆封，可调亮度。" }, media: [{ cat: "photo", file: "s3.jpg" }] },
  { id: "seed_shop_x6", cat: "special", cond: "NEW", price: 29_000, seller: "PLATFORM", status: "approved",
    ko: { title: "제주 감귤 선물세트", desc: "플랫폼 한정 특가 (예시)." }, zh: { title: "济州柑橘礼盒", desc: "平台限时特惠（示例）。" }, media: [{ cat: "photo", file: "s7.jpg" }] },
  { id: "seed_shop_x7", cat: "special", cond: "NEW", price: 55_000, seller: "PLATFORM", status: "approved",
    ko: { title: "한국 스킨케어 선물 세트", desc: "플랫폼 한정 특가 (예시)." }, zh: { title: "韩国护肤品礼袋", desc: "平台限时特惠（示例）。" }, media: [{ cat: "photo", file: "s4.jpg" }] },
  // seller1 (중고 판매자): a draft and a pending item (approval queue)
  { id: "seed_shop_1", cat: "living", cond: "USED", price: 120_000, seller: "SELLER", status: "draft",
    ko: { title: "공기청정기 (예시)", desc: "1년 사용, 필터 교체함.", extra: { defect: "모서리 긁힘 (예시)" } }, zh: { title: "空气净化器（示例）", desc: "[机器翻译] 使用1年，已换滤网。", extra: { defect: "边角有划痕（示例）" } },
    media: [{ cat: "photo", file: "s2.jpg" }] },
  { id: "seed_shop_s2", cat: "living", cond: "USED", price: 30_000, seller: "SELLER", status: "pending",
    ko: { title: "접이식 의자 2개", desc: "연동에서 직거래.", extra: { defect: "다리에 작은 흠집" } }, zh: { title: "折叠椅 2把", desc: "莲洞当面交易。", extra: { defect: "椅腿有小划痕" } },
    media: [{ cat: "photo", file: "s1.jpg" }] },
];

export async function seedContent(db: PrismaClient, ctx: Ctx) {
  const admin = { id: ctx.adminId, role: "ADMIN" as const };

  // ── shop items
  for (const [i, x] of SHOP.entries()) {
    const seller = x.seller === "SELLER" ? { sellerType: "SELLER" as const, sellerId: ctx.seller1Id, official: false } : { sellerType: "PLATFORM" as const, sellerId: null, official: true };
    const meta = x.status === "approved" ? approvedMeta(ctx.adminId, i) : x.status === "pending" ? pendingMeta : draftMeta;
    const by = x.seller === "SELLER" ? ctx.seller1Id : ctx.adminId;
    const data = { cat: x.cat, cond: x.cond, price: BigInt(x.price), ...seller, authCertified: !!x.authCertified, stock: 1, status: x.status, sort: i, createdBy: by, updatedBy: by, ...meta };
    await db.shopItem.upsert({ where: { id: x.id }, create: { id: x.id, ...data }, update: data });
    await upsertText(db, "SHOP_ITEM", x.id, x.ko, x.zh, x.status === "approved", ctx.adminId);
    await replaceMedia(db, ctx, "SHOP_ITEM", x.id, x.media, by);
    await db.$transaction((tx) => initProductFeeSplitFromTemplate(tx, "SHOP_ITEM", x.id, admin));
  }

  // ── agency + tours + travel products
  const agency = { name: "드림 여행사 (예시)", nameZh: "梦想旅行社（示例）", contactName: "이예시", phone: "064-000-1111", wechatId: "demo_travel_01", bankName: "예시은행", bankAccount: "000-0000-1111", accountHolder: "드림여행사", bizRegNo: "000-00-11111", active: true };
  await db.agency.upsert({ where: { id: AGENCY_ID }, create: { id: AGENCY_ID, ...agency }, update: agency });
  const agencyUser = await ctx.upsertStaff("agency1@m15.local", "AGENCY", "여행사 담당(개발)", { agencyId: AGENCY_ID }, ctx.pwHash, "010-0000-5001");

  const TOURS = [
    { id: "seed_tour_1", area: "east", photos: ["t1-1.jpg", "t1-2.jpg", "t1-3.jpg"],
      ko: { title: "성산일출봉", desc: "바닷가에 솟은 분화구로 유네스코 세계자연유산 '제주 화산섬과 용암동굴'의 일부입니다.\n정상에서 분화구와 바다를 내려다볼 수 있고 일출이 유명합니다.", tags: ["세계자연유산", "분화구", "일출"], extra: { address: "서귀포시 성산읍 성산리 1", openHours: "07:00~20:00 (계절별 상이)" } },
      zh: { title: "城山日出峰", desc: "海边隆起的火山口，是联合国教科文组织世界自然遗产“济州火山岛和熔岩洞”的一部分。\n登顶可以俯瞰整个火山口和大海，清晨看日出最有名。", tags: ["世界自然遗产", "火山口", "看日出"], extra: { address: "西归浦市 城山邑 城山里 1", openHours: "07:00~20:00（随季节变化）" } } },
    { id: "seed_tour_2", area: "island", photos: ["t3-1.jpg", "t3-2.jpg"],
      ko: { title: "우도", desc: "성산항에서 배로 갈 수 있는 작은 섬입니다.\n바닷물이 맑고 전기차나 자전거를 빌려 섬을 돌 수 있습니다. 땅콩 아이스크림이 명물입니다.", tags: ["배", "백사장", "자전거"], extra: { address: "제주시 우도면", openHours: "배 운항 시간에 따름" } },
      zh: { title: "牛岛", desc: "从城山港乘船即可到达的小岛。\n海水清澈，可以租电动车或自行车环岛，花生冰淇淋是当地特色。", tags: ["乘船", "白沙滩", "骑行环岛"], extra: { address: "济州市 牛岛面", openHours: "以船班时间为准" } } },
  ];
  for (const [i, t] of TOURS.entries()) {
    const data = { agencyId: AGENCY_ID, area: t.area, mapUrl: "", staffName: "小李", wechatId: "demo_travel_01", status: "approved" as const, sort: i, createdBy: agencyUser.id, updatedBy: agencyUser.id, ...approvedMeta(ctx.adminId, i) };
    await db.tour.upsert({ where: { id: t.id }, create: { id: t.id, ...data }, update: data });
    await upsertText(db, "TOUR", t.id, t.ko, t.zh, true, ctx.adminId);
    await replaceMedia(db, ctx, "TOUR", t.id, t.photos.map((file) => ({ cat: "photo" as const, file })), agencyUser.id);
  }
  const PRODUCTS: { id: string; tourId: string; price: number; capacity: number; minPeople: number; days: number; status: "approved"; photos: string[]; ko: Text; zh: Text }[] = [
    { id: "seed_travel_1", tourId: "seed_tour_1", price: 89_000, capacity: 10, minPeople: 2, days: 1, status: "approved" as const, photos: ["t1-2.jpg"],
      ko: { title: "성산일출봉·우도 동부 일일투어", desc: "중국어 가이드와 함께하는 동부 핵심 코스 (예시).", extra: { schedule: "08:00 노형동 출발 → 성산일출봉 → 우도 → 18:00 복귀", inclusions: "차량, 중국어 가이드, 우도 왕복 배편", exclusions: "식사, 개인 경비", meetingPoint: "드림타워 정문" } },
      zh: { title: "城山日出峰·牛岛 东线一日游", desc: "中文导游陪同的东部经典路线（示例）。", extra: { schedule: "08:00 老衡洞出发 → 城山日出峰 → 牛岛 → 18:00 返回", inclusions: "包车、中文导游、牛岛往返船票", exclusions: "餐费、个人消费", meetingPoint: "梦想大厦正门" } } },
    { id: "seed_travel_2", tourId: "seed_tour_2", price: 250_000, capacity: 4, minPeople: 1, days: 1, status: "approved" as const, photos: ["t3-3.jpg"],
      ko: { title: "우도 전용 차량 투어 (차량 1대)", desc: "4인까지 이용하는 전용 차량 투어 (예시).", extra: { schedule: "원하는 시간 출발, 8시간 이용", inclusions: "차량, 운전기사", exclusions: "배편, 입장료, 식사" } },
      zh: { title: "牛岛 包车游（每车）", desc: "最多4人的包车游（示例）。", extra: { schedule: "出发时间可选，用车8小时", inclusions: "车辆、司机", exclusions: "船票、门票、餐费" } } },
  ];
  for (const [i, p] of PRODUCTS.entries()) {
    const data = { agencyId: AGENCY_ID, tourId: p.tourId, price: BigInt(p.price), unit: i === 1 ? "per_vehicle" : "per_person", capacity: p.capacity, minPeople: p.minPeople, days: p.days, status: p.status, sort: i, createdBy: agencyUser.id, updatedBy: agencyUser.id, ...approvedMeta(ctx.adminId, i) };
    await db.travelProduct.upsert({ where: { id: p.id }, create: { id: p.id, ...data }, update: data });
    await upsertText(db, "TRAVEL_PRODUCT", p.id, p.ko, p.zh, true, ctx.adminId);
    await replaceMedia(db, ctx, "TRAVEL_PRODUCT", p.id, p.photos.map((file) => ({ cat: "photo" as const, file })), agencyUser.id);
    await db.$transaction((tx) => initProductFeeSplitFromTemplate(tx, "TRAVEL_PRODUCT", p.id, admin));
  }

  // ── partners (demo a1 / a2), each with its own advertiser account
  const PARTNERS = [
    // lat / lng: SAMPLE points (round numbers near Jeju city, not real shops)
    { id: "seed_partner_1", email: "advertiser1@m15.local", name: "제주 흑돼지 식당 (예시)", area: "new_jeju", category: "food", phone: "064-000-2222", couponCode: "M15PORK", lat: "33.484000", lng: "126.481000",
      media: [{ cat: "video" as const, file: "a1.mp4" }, { cat: "photo" as const, file: "a1-1.jpg" }, { cat: "photo" as const, file: "a1-2.jpg" }],
      ko: { title: "제주 흑돼지 식당 (예시)", desc: "제주 흑돼지 구이 전문점입니다.\n중국어 메뉴가 있고 위챗페이·알리페이 결제가 됩니다 (예시).", extra: { address: "제주시 노형동 (예시)", openHours: "11:00~23:00", benefit: "이 페이지를 보여 주시면 테이블당 음료 1병 무료 (예시).", benefitShort: "테이블당 음료 무료 (예시)" } },
      zh: { title: "济州黑猪肉餐厅（示例）", desc: "济州特色黑猪肉烤肉店。\n提供中文菜单，可以刷微信和支付宝（示例）。", extra: { address: "济州市 老衡洞（示例）", openHours: "11:00~23:00", benefit: "出示本页面：每桌赠送饮料一瓶（示例）。", benefitShort: "平台用户每桌赠饮料（示例）" } } },
    { id: "seed_partner_2", email: "advertiser2@m15.local", name: "드림 환전소 (예시)", area: "new_jeju", category: "exchange", phone: "064-000-3333", couponCode: "", lat: "33.489000", lng: "126.491000",
      media: [{ cat: "video" as const, file: "a2.mp4" }, { cat: "photo" as const, file: "a2-1.jpg" }, { cat: "photo" as const, file: "a2-2.jpg" }],
      ko: { title: "드림 환전소 (예시)", desc: "위안화·달러·엔화를 원화로 환전합니다.\n중국어 상담 가능 (예시).", extra: { address: "제주시 연동 (예시)", openHours: "09:00~21:00", benefit: "플랫폼 고객은 우대 환율 적용 (예시).\n자세한 환율은 매장 공지를 따릅니다.", benefitShort: "플랫폼 고객 우대 환율 (예시)" } },
      zh: { title: "梦想换钱所（示例）", desc: "人民币、美元、日元兑换韩元。\n中文服务（示例）。", extra: { address: "济州市 莲洞（示例）", openHours: "09:00~21:00", benefit: "平台用户兑换享受汇率优惠（示例）。\n具体汇率以店内公告为准。", benefitShort: "平台用户换钱汇率优惠（示例）" } } },
  ];
  for (const [i, p] of PARTNERS.entries()) {
    const data = { name: p.name, area: p.area, category: p.category, phone: p.phone, wechatId: "", couponCode: p.couponCode, mapUrl: "", lat: p.lat, lng: p.lng, coordsSource: "manual", status: "approved" as const, sort: i, createdBy: ctx.adminId, updatedBy: ctx.adminId, ...approvedMeta(ctx.adminId, i) };
    await db.partner.upsert({ where: { id: p.id }, create: { id: p.id, ...data }, update: data });
    await ctx.upsertStaff(p.email, "ADVERTISER", `광고주${i + 1}(개발)`, { partnerId: p.id }, ctx.pwHash, i === 0 ? "010-0000-6001" : null);
    await upsertText(db, "PARTNER", p.id, p.ko, p.zh, true, ctx.adminId);
    await replaceMedia(db, ctx, "PARTNER", p.id, p.media, ctx.adminId);
    await db.$transaction((tx) => initProductFeeSplitFromTemplate(tx, "PARTNER", p.id, admin));
  }
}
