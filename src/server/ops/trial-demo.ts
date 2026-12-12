/**
 * 시험 운영 체험용 예시 데이터 (`npm run trial:demo` → scripts/trial-demo.ts, image: node dist/trial-demo.js).
 * Separate from the dev seed (prisma/seed.ts, refused in production). Runs ONLY with TRIAL_MODE=1 + NODE_ENV=production
 * and only after the first ADMIN exists (approvals are recorded as that ADMIN).
 *
 * Inserts a small, clearly labelled set — every name carries "[체험용]" / "【演示】" / "[DEMO]":
 *   1 broker office + 2 brokers, 2 interpreters, 2 QR stores (+ owner accounts), 3 approved listings
 *   (2 rent + 1 estate, media copied from demo/media), 1 platform shop item, 1 agency + tour + travel product,
 *   1 partner (ad) page (+ agency / advertiser accounts), and turns ON every feature flag (autoTranslate, stats, mypage).
 * Idempotent: fixed ids (prefix trial_demo_); rows that already exist are left untouched (a re-run only fills in what is
 * missing). Account passwords are set on creation only — TRIAL_DEMO_PASSWORD (staff password policy) or a random one
 * printed once; with TRIAL_DEMO_PASSWORD set, a re-run resets the demo accounts to it.
 */
import { randomBytes } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { checkPasswordRules, hashSecret } from "../auth/password";
import { writeAudit } from "../audit";
import type { Db, Prisma } from "../db";
import { ApiError } from "../errors";
import { nextListingNo } from "../listings/number";
import { mediaPrefix } from "../media/keys";
import { probeBuffer } from "../media/probe";
import { makePhotoThumb } from "../media/thumb";
import { initProductFeeSplitFromTemplate } from "../settlement/product-fee-splits";
import { getStorage } from "../storage";
import { nextStoreCode } from "../stores/code";
import { isTrialMode } from "../trial";
import { FEATURE_FLAG_KEYS } from "@/lib/feature-flags";
import { fieldSourcesFor } from "@/lib/translatable";

type Env = Record<string, string | undefined>;

export const TRIAL_DEMO_PREFIX = "trial_demo_";
export const TRIAL_DEMO_EMAIL_DOMAIN = "trial-demo.m15.local";

/** Throws unless TRIAL_MODE=1 with NODE_ENV=production. */
export function assertTrialDemoAllowed(env: Env = process.env as Env) {
  if (!isTrialMode(env))
    throw new ApiError(400, "TRIAL_MODE_REQUIRED", "체험용 예시 데이터는 시험 운영(NODE_ENV=production, TRIAL_MODE=1)에서만 넣을 수 있습니다. 실제 운영 DB에는 넣지 마세요.");
}

const ID = {
  office: `${TRIAL_DEMO_PREFIX}office`,
  store1: `${TRIAL_DEMO_PREFIX}store_1`,
  store2: `${TRIAL_DEMO_PREFIX}store_2`,
  agency: `${TRIAL_DEMO_PREFIX}agency`,
  tour: `${TRIAL_DEMO_PREFIX}tour_1`,
  travel: `${TRIAL_DEMO_PREFIX}travel_1`,
  shop: `${TRIAL_DEMO_PREFIX}shop_1`,
  partner: `${TRIAL_DEMO_PREFIX}partner_1`,
};

type StaffRole = "BROKER" | "INTERPRETER" | "STORE" | "AGENCY" | "ADVERTISER";
interface DemoAccount {
  key: string;
  role: StaffRole;
  name: string;
  phone: string | null;
  links: { officeId?: string; storeId?: string; agencyId?: string; partnerId?: string };
}

const email = (key: string) => `${key}@${TRIAL_DEMO_EMAIL_DOMAIN}`;

const ACCOUNTS: DemoAccount[] = [
  { key: "broker1", role: "BROKER", name: "[체험용] 중개사 대표", phone: "010-0000-9101", links: { officeId: ID.office } },
  { key: "broker2", role: "BROKER", name: "[체험용] 중개사 직원", phone: null, links: { officeId: ID.office } },
  { key: "interp1", role: "INTERPRETER", name: "[체험용] 통역원 1", phone: "010-0000-9201", links: {} },
  { key: "interp2", role: "INTERPRETER", name: "[체험용] 통역원 2", phone: null, links: {} },
  { key: "store1", role: "STORE", name: "[체험용] 매장 A 사장님", phone: null, links: { storeId: ID.store1 } },
  { key: "store2", role: "STORE", name: "[체험용] 매장 B 사장님", phone: null, links: { storeId: ID.store2 } },
  { key: "agency1", role: "AGENCY", name: "[체험용] 여행사 담당", phone: null, links: { agencyId: ID.agency } },
  { key: "advertiser1", role: "ADVERTISER", name: "[체험용] 광고주", phone: null, links: { partnerId: ID.partner } },
];

type Legal = Omit<Prisma.ListingUncheckedCreateInput, "sec" | "officeId" | "createdBy" | "listingNo">;
interface DemoListing {
  id: string;
  sec: "rent" | "estate";
  ptype?: "apt";
  area: "nohyeong" | "yeon";
  est?: Record<string, string | number>;
  ko: { title: string; desc: string; tags: string[] };
  zh: { title: string; desc: string; tags: string[] };
  zhFields: Record<string, string>;
  legal: Legal;
  media: { cat: "main" | "room" | "living" | "view" | "defects" | "mapWide"; file: string; lv?: "minor" | "moderate"; note?: string }[];
}

/** SAMPLE map points (round numbers near Jeju city — not real locations); "manual" so the geocoder never replaces them */
const TRIAL_COORDS: Record<string, { lat: string; lng: string; coordsSource: string }> = {
  [`${TRIAL_DEMO_PREFIX}listing_r1`]: { lat: "33.482000", lng: "126.478000", coordsSource: "manual" },
  [`${TRIAL_DEMO_PREFIX}listing_r2`]: { lat: "33.491000", lng: "126.492000", coordsSource: "manual" },
};

const LISTINGS: DemoListing[] = [
  {
    id: `${TRIAL_DEMO_PREFIX}listing_r1`, sec: "rent", area: "nohyeong",
    ko: { title: "[체험용] 노형동 분리형 원룸", desc: "시험 운영용 예시 매물입니다. 실제 거래할 수 없습니다. 침실과 거실이 분리되어 있고 드림타워까지 걸어서 약 8분입니다.", tags: ["체험용", "드림타워 도보 8분"] },
    zh: { title: "【演示】老衡洞 一居室", desc: "测试运行用的示例房源，不能真实交易。卧室和客厅分开，步行到梦想大厦约 8 分钟。", tags: ["演示", "步行8分钟到梦想大厦"] },
    zhFields: { addr: "济州市 老衡洞（示例）", mgmtItems: "水费、网络", floor: "6楼", moveIn: "随时", parking: "1辆" },
    legal: { addr: "제주시 노형동 (예시)", areaM2: "33", objType: "MULTI_HOUSEHOLD", dealType: "MONTHLY", deposit: BigInt(1_000_000), rent: BigInt(850_000), mgmtFee: BigInt(70_000), mgmtItems: "수도, 인터넷", floorsTotal: 8, floor: "6층", approvalDate: new Date("2016-05-20"), direction: "S", rooms: 1, baths: 1, moveIn: "즉시 입주", parking: "1대", minMonths: 1, maxPeople: 2, extraOk: true, extraFee: BigInt(150_000), penalty: BigInt(300_000) },
    media: [{ cat: "main", file: "r1.mp4" }, { cat: "room", file: "r1-1.jpg" }, { cat: "living", file: "r1-2.jpg" }, { cat: "view", file: "r1-3.jpg" }, { cat: "defects", file: "r1-3.jpg", lv: "minor", note: "窗框有轻微划痕（示例）" }],
  },
  {
    id: `${TRIAL_DEMO_PREFIX}listing_r2`, sec: "rent", area: "yeon",
    ko: { title: "[체험용] 연동 투룸", desc: "시험 운영용 예시 매물입니다. 실제 거래할 수 없습니다. 방 2개와 거실, 엘리베이터가 있습니다.", tags: ["체험용", "2~3인"] },
    zh: { title: "【演示】莲洞 两居室", desc: "测试运行用的示例房源，不能真实交易。两间卧室加客厅，带电梯。", tags: ["演示", "适合2–3人"] },
    zhFields: { addr: "济州市 莲洞（示例）", mgmtItems: "水费、网络、公共电费", floor: "9楼", moveIn: "随时", parking: "1辆" },
    legal: { addr: "제주시 연동 (예시)", areaM2: "52", objType: "MULTIPLEX", dealType: "MONTHLY", deposit: BigInt(1_500_000), rent: BigInt(1_100_000), mgmtFee: BigInt(90_000), mgmtItems: "수도, 인터넷, 공용 전기", floorsTotal: 10, floor: "9층", approvalDate: new Date("2018-03-15"), direction: "SW", rooms: 2, baths: 1, moveIn: "즉시 입주", parking: "1대", minMonths: 1, maxPeople: 3, extraOk: true, extraFee: BigInt(100_000), penalty: BigInt(300_000) },
    media: [{ cat: "main", file: "r3.mp4" }, { cat: "room", file: "r3-1.jpg" }, { cat: "living", file: "r3-2.jpg" }, { cat: "view", file: "r3-3.jpg" }],
  },
  {
    id: `${TRIAL_DEMO_PREFIX}listing_e1`, sec: "estate", ptype: "apt", area: "nohyeong",
    est: { km: 1.2, min: 5, nearby: "5억~6억 원 (예시)" },
    ko: { title: "[체험용] 노형동 방 3개 아파트 매매", desc: "시험 운영용 예시 매물입니다. 실제 거래할 수 없습니다.", tags: ["체험용", "매매"] },
    zh: { title: "【演示】老衡洞 三居室公寓 出售", desc: "测试运行用的示例房源，不能真实交易。", tags: ["演示", "出售"] },
    zhFields: { addr: "济州市 老衡洞（示例）", mgmtItems: "公共电费、清洁", floor: "12楼", moveIn: "协商", parking: "每户1辆", "est.nearby": "约5亿~6亿韩元（示例）" },
    legal: { addr: "제주시 노형동 (예시)", areaM2: "84", objType: "APT", dealType: "SALE", sale: BigInt(550_000_000), mgmtFee: BigInt(180_000), mgmtItems: "공용 전기, 청소", floorsTotal: 15, floor: "12층", approvalDate: new Date("2010-06-30"), direction: "S", rooms: 3, baths: 2, moveIn: "협의", parking: "세대당 1대" },
    media: [{ cat: "main", file: "p1.mp4" }, { cat: "room", file: "p1-1.jpg" }, { cat: "living", file: "p1-2.jpg" }, { cat: "mapWide", file: "map-wide.jpg" }],
  },
];

export interface TrialDemoResult {
  created: string[];
  skipped: string[];
  accounts: { email: string; role: StaffRole; name: string }[];
  /** set when a password was generated (printed once by the CLI) or given via TRIAL_DEMO_PASSWORD */
  password: string | null;
  passwordSource: "env" | "generated" | "unchanged";
}

function generatedPassword(): string {
  // letters + digits (staff policy), 16 chars
  return "Demo" + randomBytes(9).toString("base64url").replace(/[^A-Za-z0-9]/g, "x") + "7";
}

const MIME: Record<string, string> = { mp4: "video/mp4", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };

export async function insertTrialDemo(db: Db, opts: { env?: Env; demoMediaDir: string; log?: (s: string) => void }): Promise<TrialDemoResult> {
  const env = opts.env ?? (process.env as Env);
  assertTrialDemoAllowed(env);
  const log = opts.log ?? (() => {});
  const admin = await db.user.findFirst({ where: { role: "ADMIN", status: "ACTIVE" }, orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!admin) throw new ApiError(400, "ADMIN_REQUIRED", "운영자 계정이 없습니다. 먼저 npm run admin:create 로 운영자를 만드세요.");
  try {
    await stat(path.join(opts.demoMediaDir, "r1.mp4"));
  } catch {
    throw new ApiError(400, "DEMO_MEDIA_MISSING", `예시 사진·영상 폴더를 찾을 수 없습니다: ${opts.demoMediaDir} (저장소의 demo/media, 또는 DEMO_MEDIA_DIR)`);
  }
  const actor = { id: admin.id, role: "ADMIN" as const };
  const res: TrialDemoResult = { created: [], skipped: [], accounts: [], password: null, passwordSource: "unchanged" };
  const storage = getStorage();

  const envPw = env.TRIAL_DEMO_PASSWORD;
  let pw: string | null = null;
  if (envPw) {
    const r = checkPasswordRules(envPw);
    if (!r.ok) throw new ApiError(400, r.code, `TRIAL_DEMO_PASSWORD: ${r.message}`);
    pw = envPw;
    res.passwordSource = "env";
  }
  let pwHash: string | null = pw ? await hashSecret(pw) : null;
  const hashForNew = async () => {
    if (!pwHash) {
      pw = generatedPassword();
      pwHash = await hashSecret(pw);
      res.passwordSource = "generated";
    }
    return pwHash;
  };

  const putFile = async (key: string, file: string) => {
    const bytes = new Uint8Array(await readFile(path.join(opts.demoMediaDir, file)));
    const ext = path.extname(file).slice(1).toLowerCase();
    await storage.put(key, bytes, MIME[ext] ?? "application/octet-stream");
    return { bytes, ext };
  };

  // ── office (+ published zh-CN office translation: listings of an office without it are not shown)
  if (!(await db.brokerOffice.findUnique({ where: { id: ID.office }, select: { id: true } }))) {
    await db.brokerOffice.create({ data: { id: ID.office, name: "[체험용] 드림 공인중개사사무소", addr: "제주시 노형동 (예시 주소)", tel: "064-000-0000", regNo: "체험용-0000", brokerName: "체험 중개사" } });
    await db.officeI18n.create({ data: { officeId: ID.office, lang: "zh_CN", name: "【演示】梦想公认中介事务所", addr: "济州市 老衡洞（示例地址）", brokerName: "体验中介", source: "human", reviewStatus: "published", reviewedBy: admin.id, reviewedAt: new Date() } });
    res.created.push("중개사무소 1곳");
  } else res.skipped.push("중개사무소");

  // ── QR stores
  const STORES = [
    { id: ID.store1, name: "[체험용] 매장 A", nameZh: "【演示】体验店A", industry: "편의점", photo: "a1-1.jpg" },
    { id: ID.store2, name: "[체험용] 매장 B", nameZh: "【演示】体验店B", industry: "카페", photo: "a2-1.jpg" },
  ];
  for (const st of STORES) {
    if (await db.store.findUnique({ where: { id: st.id }, select: { id: true } })) {
      res.skipped.push(`매장 ${st.name}`);
      continue;
    }
    const key = `stores/${st.id}/photo-demo.jpg`;
    const { bytes } = await putFile(key, st.photo);
    const thumb = await makePhotoThumb(bytes, "jpg");
    const thumbKey = thumb ? `stores/${st.id}/thumb-demo.jpg` : null;
    if (thumb && thumbKey) await storage.put(thumbKey, thumb, "image/jpeg");
    await db.store.create({
      data: {
        id: st.id, code: await nextStoreCode(db), name: st.name, nameZh: st.nameZh, addr: "제주시 노형동 (예시)", ownerName: "체험 사장님",
        industry: st.industry, memo: "시험 운영 체험용 예시 매장 (trial:demo)", status: "ACTIVE", photoKey: key, photoThumbKey: thumbKey, createdBy: admin.id,
      },
    });
    res.created.push(`매장 ${st.name}`);
  }

  // ── agency + partner (accounts link to them)
  if (!(await db.agency.findUnique({ where: { id: ID.agency }, select: { id: true } }))) {
    await db.agency.create({ data: { id: ID.agency, name: "[체험용] 드림 여행사", nameZh: "【演示】梦想旅行社", contactName: "체험 담당", phone: "064-000-1111", wechatId: "", bankName: "", bankAccount: "", accountHolder: "", bizRegNo: "", active: true } });
    res.created.push("여행사 1곳");
  } else res.skipped.push("여행사");

  const approvedMeta = () => ({ submittedAt: new Date(Date.now() - 86_400_000), approvedAt: new Date(), approvedBy: admin.id, rejectReason: null, hiddenAt: null });
  const upsertText = async (ownerType: "SHOP_ITEM" | "TOUR" | "TRAVEL_PRODUCT" | "PARTNER", ownerId: string, ko: { title: string; desc: string; extra?: Record<string, string> }, zh: { title: string; desc: string; extra?: Record<string, string> }) => {
    await db.contentI18n.create({ data: { ownerType, ownerId, lang: "ko", title: ko.title, desc: ko.desc, tags: [], extra: ko.extra ?? {}, source: "original", reviewStatus: "draft", updatedBy: admin.id } });
    await db.contentI18n.create({ data: { ownerType, ownerId, lang: "zh_CN", title: zh.title, desc: zh.desc, tags: [], extra: zh.extra ?? {}, source: "human", reviewStatus: "published", reviewedBy: admin.id, reviewedAt: new Date(), updatedBy: admin.id } });
  };
  const addContentMedia = async (ownerType: "SHOP_ITEM" | "TOUR" | "TRAVEL_PRODUCT" | "PARTNER", ownerId: string, files: { cat: "photo" | "video"; file: string }[]) => {
    const sortByCat: Record<string, number> = {};
    for (const [k, m] of files.entries()) {
      const id = `${ownerId}_m${k}`;
      const prefix = mediaPrefix({ listingId: null, ownerType, ownerId });
      const ext = path.extname(m.file).slice(1);
      const key = `${prefix}/${id}.${ext}`;
      const { bytes } = await putFile(key, m.file);
      const video = ext === "mp4";
      const probe = await probeBuffer(bytes, ext);
      let thumbKey: string | null = null;
      if (!video) {
        const t = await makePhotoThumb(bytes, ext);
        if (t) {
          thumbKey = `${prefix}/${id}-t.jpg`;
          await storage.put(thumbKey, t, "image/jpeg");
        }
      }
      const sort = (sortByCat[m.cat] = (sortByCat[m.cat] ?? -1) + 1);
      await db.media.create({
        data: {
          id, listingId: null, ownerType, ownerId, category: m.cat, kind: video ? "video" : "photo", storageKey: key, thumbKey, mime: MIME[ext] ?? "image/jpeg",
          sizeBytes: bytes.byteLength, durationSec: video && probe?.durationSec != null ? Math.ceil(probe.durationSec) : null, width: probe?.width ?? null, height: probe?.height ?? null,
          processStatus: "ready", sort, uploadedBy: admin.id,
        },
      });
    }
  };

  if (!(await db.partner.findUnique({ where: { id: ID.partner }, select: { id: true } }))) {
    await db.partner.create({ data: { id: ID.partner, name: "[체험용] 흑돼지 식당", area: "new_jeju", category: "food", phone: "064-000-2222", wechatId: "", couponCode: "DEMO", mapUrl: "", lat: "33.486000", lng: "126.486000", coordsSource: "manual", status: "approved", sort: 0, createdBy: admin.id, updatedBy: admin.id, ...approvedMeta() } });
    await upsertText("PARTNER", ID.partner,
      { title: "[체험용] 흑돼지 식당", desc: "시험 운영용 예시 상점입니다.", extra: { address: "제주시 노형동 (예시)", openHours: "11:00~23:00", benefit: "예시 혜택: 음료 1병 무료 (실제 아님)", benefitShort: "예시 혜택 (실제 아님)" } },
      { title: "【演示】黑猪肉餐厅", desc: "测试运行用的示例商家。", extra: { address: "济州市 老衡洞（示例）", openHours: "11:00~23:00", benefit: "示例优惠：赠饮料一瓶（非真实）", benefitShort: "示例优惠（非真实）" } });
    await addContentMedia("PARTNER", ID.partner, [{ cat: "video", file: "a1.mp4" }, { cat: "photo", file: "a1-1.jpg" }, { cat: "photo", file: "a1-2.jpg" }]);
    await db.$transaction((tx) => initProductFeeSplitFromTemplate(tx, "PARTNER", ID.partner, actor));
    res.created.push("제휴 상점(광고) 1곳");
  } else res.skipped.push("제휴 상점");

  // ── accounts
  for (const a of ACCOUNTS) {
    const mail = email(a.key);
    const existing = await db.user.findUnique({ where: { email: mail }, select: { id: true } });
    if (existing) {
      if (pwHash && res.passwordSource === "env") await db.user.update({ where: { id: existing.id }, data: { passwordHash: pwHash, status: "ACTIVE", failedAttempts: 0, lockedUntil: null } });
      res.skipped.push(`계정 ${mail}`);
    } else {
      const u = await db.user.create({ data: { role: a.role, email: mail, name: a.name, phone: a.phone, passwordHash: await hashForNew(), ...a.links } });
      await writeAudit(db, { actor, action: "user.create", targetType: "user", targetId: u.id, after: { role: a.role, email: mail, name: a.name, via: "trial:demo" } });
      res.created.push(`계정 ${mail}`);
    }
    res.accounts.push({ email: mail, role: a.role, name: a.name });
  }
  const broker1 = await db.user.findUniqueOrThrow({ where: { email: email("broker1") }, select: { id: true } });
  const agencyUser = await db.user.findUniqueOrThrow({ where: { email: email("agency1") }, select: { id: true } });

  // ── listings (approved; ko original + published zh-CN translation)
  for (const s of LISTINGS) {
    if (await db.listing.findUnique({ where: { id: s.id }, select: { id: true } })) {
      res.skipped.push(`매물 ${s.ko.title}`);
      continue;
    }
    const now = new Date();
    const l = await db.listing.create({
      data: {
        ...s.legal, ...(TRIAL_COORDS[s.id] ?? {}), id: s.id, listingNo: await nextListingNo(db, s.sec), sec: s.sec, ptype: s.ptype ?? null, est: s.est ?? undefined, area: s.area, officeId: ID.office,
        status: "approved", createdBy: broker1.id, updatedBy: broker1.id, submittedAt: new Date(now.getTime() - 86_400_000), approvedAt: now, approvedBy: admin.id, firstApprovedAt: now,
      },
    });
    await db.listingI18n.create({ data: { listingId: s.id, lang: "ko", ...s.ko, source: "original", reviewStatus: "draft", updatedBy: broker1.id } });
    await db.listingI18n.create({
      data: {
        listingId: s.id, lang: "zh_CN", ...s.zh, fields: s.zhFields, source: "human",
        fieldSources: fieldSourcesFor({ sec: s.sec, ptype: s.ptype ?? null, legal: s.legal as never, est: s.est ?? {} }, Object.keys(s.zhFields)),
        reviewStatus: "published", reviewedBy: admin.id, reviewedAt: now,
      },
    });
    const sortByCat: Record<string, number> = {};
    for (const [k, m] of s.media.entries()) {
      const mediaId = `${s.id}_m${k}`;
      const ext = path.extname(m.file).slice(1);
      const key = `listings/${s.id}/${mediaId}.${ext}`;
      const { bytes } = await putFile(key, m.file);
      const video = ext === "mp4";
      const probe = await probeBuffer(bytes, ext);
      let thumbKey: string | null = null;
      if (!video) {
        const t = await makePhotoThumb(bytes, ext);
        if (t) {
          thumbKey = `listings/${s.id}/${mediaId}-t.jpg`;
          await storage.put(thumbKey, t, "image/jpeg");
        }
      }
      const sort = (sortByCat[m.cat] = (sortByCat[m.cat] ?? -1) + 1);
      await db.media.create({
        data: {
          id: mediaId, listingId: s.id, ownerType: "LISTING", ownerId: s.id, category: m.cat, kind: video ? "video" : "photo", storageKey: key, thumbKey,
          mime: MIME[ext] ?? "image/jpeg", sizeBytes: bytes.byteLength, durationSec: video && probe?.durationSec != null ? Math.ceil(probe.durationSec) : null,
          width: probe?.width ?? null, height: probe?.height ?? null, processStatus: "ready", defectLevel: m.lv ?? null, noteZh: m.note ?? null, sort, uploadedBy: broker1.id,
        },
      });
    }
    await writeAudit(db, { actor, action: "trial_demo.listing", targetType: "listing", targetId: l.id, after: { listingNo: l.listingNo, via: "trial:demo" } });
    res.created.push(`매물 ${l.listingNo} ${s.ko.title}`);
  }

  // ── platform shop item
  if (!(await db.shopItem.findUnique({ where: { id: ID.shop }, select: { id: true } }))) {
    await db.shopItem.create({ data: { id: ID.shop, cat: "living", cond: "NEW", price: BigInt(18_000), sellerType: "PLATFORM", sellerId: null, official: true, authCertified: false, stock: 1, status: "approved", sort: 0, createdBy: admin.id, updatedBy: admin.id, ...approvedMeta() } });
    await upsertText("SHOP_ITEM", ID.shop, { title: "[체험용] 눈 보호 스탠드", desc: "시험 운영용 예시 상품입니다. 실제 판매하지 않습니다." }, { title: "【演示】护眼台灯", desc: "测试运行用的示例商品，不真实销售。" });
    await addContentMedia("SHOP_ITEM", ID.shop, [{ cat: "photo", file: "s3.jpg" }]);
    await db.$transaction((tx) => initProductFeeSplitFromTemplate(tx, "SHOP_ITEM", ID.shop, actor));
    res.created.push("쇼핑 상품 1개");
  } else res.skipped.push("쇼핑 상품");

  // ── tour + travel product (agency)
  if (!(await db.tour.findUnique({ where: { id: ID.tour }, select: { id: true } }))) {
    await db.tour.create({ data: { id: ID.tour, agencyId: ID.agency, area: "east", mapUrl: "", staffName: "체험 담당", wechatId: "", status: "approved", sort: 0, createdBy: agencyUser.id, updatedBy: agencyUser.id, ...approvedMeta() } });
    await upsertText("TOUR", ID.tour,
      { title: "[체험용] 성산일출봉", desc: "시험 운영용 예시 관광지입니다.", extra: { address: "서귀포시 성산읍 (예시)", openHours: "07:00~20:00" } },
      { title: "【演示】城山日出峰", desc: "测试运行用的示例景点。", extra: { address: "西归浦市 城山邑（示例）", openHours: "07:00~20:00" } });
    await addContentMedia("TOUR", ID.tour, [{ cat: "photo", file: "t1-1.jpg" }, { cat: "photo", file: "t1-2.jpg" }]);
    res.created.push("관광지 1곳");
  } else res.skipped.push("관광지");
  if (!(await db.travelProduct.findUnique({ where: { id: ID.travel }, select: { id: true } }))) {
    await db.travelProduct.create({ data: { id: ID.travel, agencyId: ID.agency, tourId: ID.tour, price: BigInt(89_000), unit: "per_person", capacity: 10, minPeople: 2, days: 1, status: "approved", sort: 0, createdBy: agencyUser.id, updatedBy: agencyUser.id, ...approvedMeta() } });
    await upsertText("TRAVEL_PRODUCT", ID.travel,
      { title: "[체험용] 동부 일일투어", desc: "시험 운영용 예시 여행상품입니다. 실제 예약되지 않습니다.", extra: { schedule: "08:00 출발 → 성산일출봉 → 18:00 복귀 (예시)", inclusions: "차량, 중국어 가이드 (예시)", exclusions: "식사", meetingPoint: "드림타워 정문 (예시)" } },
      { title: "【演示】东线一日游", desc: "测试运行用的示例旅游产品，不会真实预订。", extra: { schedule: "08:00 出发 → 城山日出峰 → 18:00 返回（示例）", inclusions: "包车、中文导游（示例）", exclusions: "餐费", meetingPoint: "梦想大厦正门（示例）" } });
    await addContentMedia("TRAVEL_PRODUCT", ID.travel, [{ cat: "photo", file: "t1-3.jpg" }]);
    await db.$transaction((tx) => initProductFeeSplitFromTemplate(tx, "TRAVEL_PRODUCT", ID.travel, actor));
    res.created.push("여행상품 1개");
  } else res.skipped.push("여행상품");

  // ── feature flags: a trial shows every screen (自动翻译·통계·마이페이지). Real operation decides per flag in /admin/settings.
  for (const key of FEATURE_FLAG_KEYS) {
    const f = await db.featureFlag.findUnique({ where: { key }, select: { enabled: true } });
    if (f?.enabled) continue;
    await db.featureFlag.upsert({ where: { key }, create: { key, enabled: true, updatedBy: admin.id }, update: { enabled: true, updatedBy: admin.id } });
    await writeAudit(db, { actor, action: "feature_flag.update", targetType: "feature_flag", targetId: key, before: { enabled: f?.enabled ?? false }, after: { enabled: true, via: "trial:demo" } });
    res.created.push(`기능 켜기: ${key}`);
  }

  res.password = res.passwordSource === "unchanged" ? null : pw;
  log(`체험용 데이터: 새로 ${res.created.length}건, 이미 있음 ${res.skipped.length}건`);
  return res;
}
