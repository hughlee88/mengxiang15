/**
 * 2026-12-09 owner decisions — DB integration:
 *  - 帮我找 (FIND_REQUEST): contact (WeChat ID or phone), ≥ 2 item fields (photos count as one), category, link
 *    normalization, details stored, photos linked; FIND_REQUEST_V1 to ADMIN users only (no broker / interpreter), no
 *    contact values in the payload; ADMIN-only visibility (broker / interpreter 404, photo download forbidden, no
 *    interpreter assignment)
 *  - 내 물건 팔기 only in 생활용품 (CATEGORY_NOT_ALLOWED otherwise)
 *  - 제휴 문의 (PARTNERSHIP): sector / message / ≥ 2 contacts; e-mail stored in its PII column; PARTNERSHIP_V1 to ADMIN users
 *    only; 기타 문의 tab
 *  - 상담 관리 tabs (group filter)
 *  - 화장품·건강보조식품 shop items: USED refused on create and edit; public list ignores cond for beauty
 * Runs against a THROWAWAY database after `prisma migrate deploy` + `prisma db seed`. Skipped unless
 * M15_TEST_DATABASE_URL:  M15_TEST_DATABASE_URL=postgresql://…/m15_test_x npx vitest run tests/unit/find-partnership-db.test.ts
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiError } from "@/server/errors";
import type { Actor } from "@/server/rbac/ownership";

const URL = process.env.M15_TEST_DATABASE_URL;
const d = URL ? describe : describe.skip;
if (URL) process.env.DATABASE_URL = URL;

async function code(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    if (e instanceof ApiError) return e.code;
    if (e instanceof Error) return e.constructor.name + ":" + e.message.slice(0, 200);
    throw e;
  }
}

let vseq = 0;
const vid = () => "v" + (Date.now().toString(16) + (++vseq).toString(16).padStart(6, "0")).padStart(32, "0");

d("帮我找 / 제휴 문의 / beauty — DB", () => {
  let storageDir = "";
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let admin: Actor, broker1: Actor, interp1: Actor;
  let adminIds: string[] = [];
  let inq: typeof import("@/server/inquiries/service");
  let sp: typeof import("@/server/inquiries/sell-photos");
  let content: typeof import("@/server/content/service");
  let pub: typeof import("@/server/content/public");

  const ip = "203.0.113.9";
  const find = (body: Record<string, unknown>, visitorId: string | null = vid()) =>
    inq.submitInquiry({ kind: "FIND_REQUEST", consent: true, ...body }, { visitorId, userId: null, ip });
  const partner = (body: Record<string, unknown>, visitorId: string | null = vid()) =>
    inq.submitInquiry({ kind: "PARTNERSHIP", consent: true, ...body }, { visitorId, userId: null, ip });

  /** an uploaded (unlinked) photo row for `visitorId` without ffmpeg: the token is what the upload would return */
  async function fakePhoto(visitorId: string) {
    const id = "sp" + randomBytes(10).toString("hex");
    const token = randomBytes(32).toString("base64url");
    await db.sellRequestPhoto.create({
      data: {
        id, tokenHash: sp.hashSellToken(token), visitorId, storageKey: `private/sell/${id}.jpg`, thumbKey: `private/sell/${id}_t.jpg`,
        mime: "image/jpeg", sourceMime: "image/jpeg", sizeBytes: 1000, width: 10, height: 10, expiresAt: new Date(Date.now() + 3_600_000),
      },
    });
    return { id, token };
  }

  async function recipientsOf(inquiryId: string, template: string) {
    const rows = await db.notification.findMany({ where: { relatedId: inquiryId, template }, select: { recipientUserId: true, payload: true } });
    const users = await db.user.findMany({ where: { id: { in: rows.map((r) => r.recipientUserId!) } }, select: { id: true, role: true } });
    return { rows, roles: [...new Set(users.map((u) => u.role))], userIds: [...new Set(rows.map((r) => r.recipientUserId!))].sort() };
  }

  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(os.tmpdir(), "m15-find-storage-"));
    process.env.STORAGE_DIR = storageDir;
    db = (await import("@/server/db")).getDb();
    inq = await import("@/server/inquiries/service");
    sp = await import("@/server/inquiries/sell-photos");
    content = await import("@/server/content/service");
    pub = await import("@/server/content/public");
    (await import("@/server/translate/jobs")).setTranslationScheduler(() => {});
    const u = async (email: string) => {
      const x = await db.user.findUniqueOrThrow({ where: { email } });
      return { id: x.id, role: x.role, officeId: x.officeId, storeId: x.storeId, agencyId: x.agencyId, partnerId: x.partnerId } as Actor;
    };
    admin = await u("admin@m15.local");
    broker1 = await u("broker1@m15.local");
    interp1 = await u("interp1@m15.local");
    adminIds = (await db.user.findMany({ where: { role: "ADMIN", status: "ACTIVE" }, select: { id: true } })).map((x) => x.id).sort();
  });
  afterAll(async () => {
    await db?.$disconnect();
    if (storageDir) await rm(storageDir, { recursive: true, force: true });
  });

  it("帮我找 validation: contact required, ≥ 2 item fields (photos count as one), category, link", async () => {
    expect(await code(find({ find: { cat: "beauty", brand: "雪花秀", title: "润燥精华" } }))).toBe("CONTACT_REQUIRED");
    expect(await code(find({ wechatId: "wx_find1", find: { cat: "beauty", brand: "雪花秀" } }))).toBe("FIND_TOO_FEW");
    expect(await code(find({ wechatId: "wx_find1", find: { cat: "beauty", brand: "  ", title: "" } }))).toBe("FIND_TOO_FEW");
    expect(await code(find({ wechatId: "wx_find1" }))).toBe("FIND_REQUIRED");
    expect(await code(find({ wechatId: "wx_find1", find: { cat: "special", brand: "a", title: "b" } }))).toBe("CATEGORY_NOT_ALLOWED");
    expect(await code(find({ wechatId: "wx_find1", find: { cat: "luxury", brand: "a", link: "javascript:alert(1)" } }))).toBe("FIND_LINK_INVALID");
    expect(await code(find({ wechatId: "wx_find1", find: { cat: "living", brand: "a", qty: 0 } }))).toMatch(/^ZodError/);
    // one field + a photo = 2
    const v = vid();
    const ph = await fakePhoto(v);
    const r = await find({ phone: "+86 138 0000 0000", find: { cat: "living", title: "电热毯" }, photoTokens: [ph.token] }, v);
    expect(r.duplicate).toBe(false);
    const row = await db.inquiry.findUniqueOrThrow({ where: { id: r.inquiry.id } });
    expect(row).toMatchObject({ kind: "FIND_REQUEST", wechatId: "", phone: "+86 138 0000 0000", targetId: null, officeId: null });
    expect(await db.sellRequestPhoto.findUniqueOrThrow({ where: { id: ph.id } })).toMatchObject({ inquiryId: r.inquiry.id, sort: 0 });
    // tokens are refused for kinds without photos
    const v2 = vid();
    const ph2 = await fakePhoto(v2);
    expect(await code(inq.submitInquiry({ kind: "ASK", wechatId: "wx_find2", message: "hi", consent: true, photoTokens: [ph2.token] }, { visitorId: v2, userId: null, ip }))).toBe("PHOTOS_NOT_ALLOWED");
  });

  it("帮我找 → details stored, ADMIN-only notification without contact values, ADMIN-only visibility, 상품 구입 문의 tab", async () => {
    const v = vid();
    const ph = await fakePhoto(v);
    const r = await find({
      wechatId: "wx_find_ok", phone: "010-1234-5678",
      find: {
        cat: "beauty", brand: " 雪花秀 ", title: "润燥精华", qty: 2, code: "SWS-120", maxPrice: 350000, neededBy: "12月20日前", pickup: "deliver",
        link: "【淘宝】好物 https://Item.Example.cn/p?id=1 复制打开", notes: "120ml",
      },
      photoTokens: [ph.token],
    }, v);
    const id = r.inquiry.id;
    const det = await inq.getInquiry(admin, id, "ip");
    expect(det.details).toEqual({
      cat: "beauty", brand: "雪花秀", title: "润燥精华", qty: 2, code: "SWS-120", maxPrice: 350000, neededBy: "12月20日前", pickup: "deliver",
      link: "https://item.example.cn/p?id=1", notes: "120ml",
    });
    expect(det).toMatchObject({ kind: "FIND_REQUEST", wechatId: "wx_find_ok", phone: "010-1234-5678" });
    expect(det.sellPhotos?.map((p) => p.id)).toEqual([ph.id]);

    // notification: ADMIN users only (every active admin), FIND_REQUEST_V2 — 2026-12-10: nothing the customer typed, no contact values
    const n = await recipientsOf(id, "FIND_REQUEST_V2");
    expect(n.roles).toEqual(["ADMIN"]);
    expect(n.userIds).toEqual(adminIds);
    for (const row of n.rows) expect(Object.keys(row.payload as object).sort()).toEqual(["링크", "응답기한분", "접수시각"].sort());
    expect(String((n.rows[0]!.payload as Record<string, unknown>).링크)).toContain(`/admin/inquiries/${id}`);
    expect(JSON.stringify(n.rows.map((x) => x.payload))).not.toMatch(/wx_find_ok|1234-5678|雪花秀|润燥精华|SWS-120|350|120ml|淘宝|12月20日/);
    expect(await db.notification.count({ where: { relatedId: id, template: { not: "FIND_REQUEST_V2" } } })).toBe(0);
    expect(await db.notification.count({ where: { relatedId: id, recipientUserId: { in: [broker1.id, interp1.id] } } })).toBe(0);

    // RBAC: brokers / interpreters never see it (404 = id not confirmed), never get the photos
    expect(await code(inq.getInquiry(broker1, id, "ip"))).toBe("NOT_FOUND");
    expect(await code(inq.getInquiry(interp1, id, "ip"))).toBe("NOT_FOUND");
    expect((await inq.listInquiries(broker1, inq.parseListQuery(new URLSearchParams({ take: "200" })))).items.map((x) => x.id)).not.toContain(id);
    expect((await inq.listInquiries(interp1, inq.parseListQuery(new URLSearchParams({ take: "200" })))).items.map((x) => x.id)).not.toContain(id);
    expect(await code(sp.authorizeSellPhotoDownload(broker1, id, ph.id, "thumb", "ip"))).toBe("FORBIDDEN");
    expect(await code(sp.authorizeSellPhotoDownload(interp1, id, ph.id, "thumb", "ip"))).toBe("FORBIDDEN");
    expect((await sp.authorizeSellPhotoDownload(admin, id, ph.id, "thumb", "ip")).id).toBe(ph.id);
    // ADMIN-only: cannot be assigned to an interpreter (no INQ_ASSIGNED_V1, interpreter still 404)
    expect(await code(inq.assignInterpreter(admin, id, { interpreterId: interp1.id }, "ip"))).toBe("ADMIN_ONLY_KIND");
    expect(await code(inq.getInquiry(interp1, id, "ip"))).toBe("NOT_FOUND");
    expect(await db.notification.count({ where: { relatedId: id, template: "INQ_ASSIGNED_V1" } })).toBe(0);

    // 상담 관리 tabs
    const ids = async (group: string) => (await inq.listInquiries(admin, inq.parseListQuery(new URLSearchParams({ group, take: "200" })))).items.map((x) => x.id);
    expect(await ids("shop")).toContain(id);
    expect(await ids("estate")).not.toContain(id);
    expect(await ids("other")).not.toContain(id);
    const row = (await inq.listInquiries(admin, inq.parseListQuery(new URLSearchParams({ kind: "FIND_REQUEST", take: "200" })))).items.find((x) => x.id === id);
    expect(row).toMatchObject({ wechatIdMasked: "wx******ok", hasPhone: true });
    expect(JSON.stringify(row)).not.toContain("1234-5678");
  });

  it("내 물건 팔기: 생활용품 only", async () => {
    const base = { kind: "SELL_REQUEST", wechatId: "wx_sell_lv", consent: true };
    for (const cat of ["luxury", "beauty", "special"])
      expect(await code(inq.submitInquiry({ ...base, sell: { cat, cond: "NEW", title: "x", price: 1000 } }, { visitorId: vid(), userId: null, ip }))).toBe("CATEGORY_NOT_ALLOWED");
    const ok = await inq.submitInquiry({ ...base, sell: { cat: "living", cond: "NEW", title: "电饭煲", price: 20000 } }, { visitorId: vid(), userId: null, ip });
    expect(ok.inquiry.kind).toBe("SELL_REQUEST");
  });

  it("제휴 문의: sector / message / ≥ 2 contacts; e-mail column; ADMIN-only notification; 기타 문의 tab", async () => {
    const good = { partnership: { sector: "food" }, name: "济州小馆", message: "想在平台上推广我们的餐厅。", phone: "010-2222-3333", email: "owner@example.com" };
    expect(await code(partner({ ...good, partnership: { sector: "" } }))).toBe("SECTOR_REQUIRED");
    expect(await code(partner({ ...good, partnership: undefined }))).toBe("SECTOR_REQUIRED");
    expect(await code(partner({ ...good, partnership: { sector: "toString" } }))).toBe("SECTOR_REQUIRED");
    expect(await code(partner({ ...good, message: "  " }))).toBe("MESSAGE_REQUIRED");
    expect(await code(partner({ ...good, email: null }))).toBe("CONTACTS_TOO_FEW");
    expect(await code(partner({ ...good, email: "owner@" }))).toBe("EMAIL_FORMAT");
    expect(await code(partner({ ...good, phone: "12" }))).toBe("PHONE_FORMAT");
    expect(await code(partner({ ...good, wechatId: "bad id" }))).toBe("WECHAT_ID_FORMAT");
    const v = vid();
    const ph = await fakePhoto(v);
    const r = await partner({ ...good, photoTokens: [ph.token] }, v);
    const id = r.inquiry.id;
    const row = await db.inquiry.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ kind: "PARTNERSHIP", wechatId: "", phone: "010-2222-3333", email: "owner@example.com", name: "济州小馆", note: "想在平台上推广我们的餐厅。", details: { sector: "food" } });

    const det = await inq.getInquiry(admin, id, "ip");
    expect(det).toMatchObject({ email: "owner@example.com", details: { sector: "food" } });
    expect(det.sellPhotos?.map((p) => p.id)).toEqual([ph.id]);
    const log = await db.piiAccessLog.findFirst({ where: { targetType: "inquiry", targetId: id }, orderBy: { at: "desc" } });
    expect(log?.fields).toContain("email");

    const n = await recipientsOf(id, "PARTNERSHIP_V1");
    expect(n.roles).toEqual(["ADMIN"]);
    expect(n.userIds).toEqual(adminIds);
    expect(n.rows[0]!.payload).toMatchObject({ 부문: "음식점", 연락수단: "전화번호 · 이메일", 사진: "1장" });
    expect(JSON.stringify(n.rows.map((x) => x.payload))).not.toMatch(/owner@example|2222-3333|济州小馆|推广/);
    expect(await code(inq.getInquiry(broker1, id, "ip"))).toBe("NOT_FOUND");
    expect(await code(inq.getInquiry(interp1, id, "ip"))).toBe("NOT_FOUND");
    expect(await code(inq.assignInterpreter(admin, id, { interpreterId: interp1.id }, "ip"))).toBe("ADMIN_ONLY_KIND");

    const ids = async (group: string) => (await inq.listInquiries(admin, inq.parseListQuery(new URLSearchParams({ group, take: "200" })))).items.map((x) => x.id);
    expect(await ids("other")).toContain(id);
    expect(await ids("shop")).not.toContain(id);

    // wechat + e-mail (no phone) is also two contacts; e-mail is refused on other kinds
    expect((await partner({ ...good, phone: null, wechatId: "wx_partner2", email: "b@example.org", partnership: { sector: "other" } })).inquiry.kind).toBe("PARTNERSHIP");
    expect(await code(inq.submitInquiry({ kind: "ASK", wechatId: "wx_ask_e", message: "hi", email: "a@b.co", consent: true }, { visitorId: vid(), userId: null, ip }))).toBe("EMAIL_NOT_ALLOWED");
  });

  it("화장품·건강보조식품 items: new only (create / edit), public list ignores cond", async () => {
    expect(await code(content.createContent(admin, "SHOP_ITEM", { cat: "beauty", cond: "USED", price: 30000, ko: { title: "에센스", extra: { defect: "없음" } } }, "ip"))).toBe("USED_NOT_ALLOWED");
    const { item } = await content.createContent(admin, "SHOP_ITEM", { cat: "beauty", cond: "NEW", price: 30000, ko: { title: "에센스 (예시)" } }, "ip");
    expect(await code(content.updateContent(admin, "SHOP_ITEM", item.id, { cond: "USED", ko: { extra: { defect: "없음" } } }, "ip"))).toBe("USED_NOT_ALLOWED");
    // a used living item cannot be moved into beauty
    const used = await content.createContent(admin, "SHOP_ITEM", { cat: "living", cond: "USED", price: 1000, ko: { title: "의자", extra: { defect: "없음" } } }, "ip");
    expect(await code(content.updateContent(admin, "SHOP_ITEM", used.item.id, { cat: "beauty" }, "ip"))).toBe("USED_NOT_ALLOWED");
    expect((await content.updateContent(admin, "SHOP_ITEM", used.item.id, { cat: "beauty", cond: "NEW" }, "ip")).item).toMatchObject({ cat: "beauty", cond: "NEW" });
    // public filter: cond is ignored for beauty (no chips) — same result with or without cond=USED
    const list = async (q: Record<string, string>) => (await pub.listPublicContent("SHOP_ITEM", new URLSearchParams({ lang: "zh-CN", ...q }))).items.map((x) => x?.id);
    expect(await list({ cat: "beauty", cond: "USED" })).toEqual(await list({ cat: "beauty" }));
    expect(await code(pub.listPublicContent("SHOP_ITEM", new URLSearchParams({ lang: "zh-CN", cat: "nope" })))).toMatch(/^ZodError/);
  });
});
