/**
 * 거래 중단 (owner decision 2026-12-10) — DB flow on the seed data:
 *  - agency deactivation: AGENCY accounts suspended (+ sessions deleted, audited), a separately suspended account stays
 *    suspended after re-activation; tours / travel products hidden from public lists, details, favorites, media,
 *    inquiry submission; re-activation brings everything back (no data changed)
 *  - office deactivation: BROKER accounts suspended / restored, listings hidden (feed, detail, inquiry)
 *  - supplier deactivation: shop items bought from it hidden; orders refused
 *  - session rejects a user of an inactive partner even if the account was left ACTIVE (defence in depth)
 *  - agency travel inquiries cannot be assigned to an interpreter; a mis-assigned one stays invisible to the interpreter
 * THROWAWAY database only; skipped unless M15_TEST_DATABASE_URL is set.
 */
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/server/errors";
import type { Actor } from "@/server/rbac/ownership";

vi.mock("next/server", async (orig) => {
  const m = await orig<typeof import("next/server")>();
  return { ...m, connection: async () => {}, after: (fn: () => unknown) => { void Promise.resolve().then(fn); } };
});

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
const futureDay = (days: number) => new Date(Date.now() + 9 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);
let vseq = 0;
const ctx = () => ({ visitorId: `pdv_${++vseq}_${Date.now()}`, userId: null, ip: "8.8.8.8" });

d("partner deactivation (거래 중단) — DB", () => {
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let INQ: typeof import("@/server/inquiries/service");
  let PUB: typeof import("@/server/content/public");
  let LS: typeof import("@/server/listings/service");
  let AG: typeof import("@/server/agencies");
  let OF: typeof import("@/server/offices");
  let SUP: typeof import("@/server/commerce/suppliers");
  let ME: typeof import("@/server/commerce/me");
  let US: typeof import("@/server/users");
  let PS: typeof import("@/server/partner-status");
  let SES: typeof import("@/server/auth/session");
  let admin: Actor, agency1: Actor, interp1: Actor, customer: Actor;
  let agency2Id: string;

  const u = async (email: string) => {
    const x = await db.user.findFirstOrThrow({ where: { email } });
    return { id: x.id, role: x.role, officeId: x.officeId, storeId: x.storeId, agencyId: x.agencyId, partnerId: x.partnerId } as Actor;
  };
  const reqWith = async (userId: string, role: Actor["role"]) => {
    const { COOKIES } = await import("@/server/config");
    const s = await SES.createSession(userId, role, null, null);
    return new NextRequest("http://localhost/api/auth/me", { headers: { cookie: `${COOKIES.session}=${s.token}` } });
  };
  const pubIds = async (type: "SHOP_ITEM" | "TOUR" | "TRAVEL_PRODUCT", qs = "lang=ko&take=50") =>
    ((await PUB.listPublicContent(type, new URLSearchParams(qs), db)).items as { id: string }[]).map((x) => x.id);

  beforeAll(async () => {
    db = (await import("@/server/db")).getDb();
    INQ = await import("@/server/inquiries/service");
    PUB = await import("@/server/content/public");
    LS = await import("@/server/listings/service");
    AG = await import("@/server/agencies");
    OF = await import("@/server/offices");
    SUP = await import("@/server/commerce/suppliers");
    ME = await import("@/server/commerce/me");
    US = await import("@/server/users");
    PS = await import("@/server/partner-status");
    SES = await import("@/server/auth/session");
    admin = await u("admin@m15.local");
    agency1 = await u("agency1@m15.local");
    interp1 = await u("interp1@m15.local");
    customer = await db.user.findFirstOrThrow({ where: { role: "CUSTOMER" } }).then((x) => ({ id: x.id, role: x.role }) as Actor);
    // a second AGENCY account that an ADMIN suspends separately (must stay suspended after re-activation)
    const second = await db.user.create({ data: { role: "AGENCY", email: "pd-agency-2@m15.local", name: "여행사 직원(시험)", agencyId: "seed_agency_1" } });
    agency2Id = second.id;
    await US.patchUser(admin, second.id, { status: "DISABLED" }, "ip");
  });
  afterAll(async () => {
    await db?.$disconnect();
  });

  // ───────────────────────────── agency travel inquiries ↔ interpreters ─────────────────────────────

  it("agency travel inquiry: interpreter assignment refused (Korean 409), mis-assigned one invisible to the interpreter", async () => {
    const r = await INQ.submitInquiry({ wechatId: "wx_pd_tour1", consent: true, kind: "TOUR", targetId: "seed_travel_1", date: futureDay(5), people: 2 }, ctx(), db);
    const id = r.inquiry.id;
    expect((await db.inquiry.findUniqueOrThrow({ where: { id } })).agencyId).toBe("seed_agency_1");
    let err: unknown = null;
    try {
      await INQ.assignInterpreter(admin, id, { interpreterId: interp1.id }, "ip", db);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("AGENCY_INQUIRY");
    expect((err as ApiError).status).toBe(409);
    expect((err as ApiError).message).toMatch(/여행사/);
    expect((await db.inquiry.findUniqueOrThrow({ where: { id } })).interpreterId).toBeNull();
    // un-assigning (null) is still allowed (cleans up legacy data)
    expect(await code(INQ.assignInterpreter(admin, id, { interpreterId: null }, "ip", db))).toBeNull();
    // mis-assigned directly in the DB → still invisible to the interpreter (scope + row check)
    await db.inquiry.update({ where: { id }, data: { interpreterId: interp1.id } });
    expect((await INQ.listInquiries(interp1, {}, db)).items.map((i) => i.id)).not.toContain(id);
    expect(await code(INQ.getInquiry(interp1, id, "ip", db))).toBe("NOT_FOUND");
    // the agency still sees it
    expect((await INQ.listInquiries(agency1, {}, db)).items.map((i) => i.id)).toContain(id);
    // an interpreter can still be assigned to a normal inquiry
    const rent = await db.inquiry.findUniqueOrThrow({ where: { id: "seed_inq_3" } });
    expect(await code(INQ.assignInterpreter(admin, rent.id, { interpreterId: interp1.id }, "ip", db))).toBeNull();
    expect((await INQ.listInquiries(interp1, {}, db)).items.map((i) => i.id)).toContain(rent.id);
  });

  // ───────────────────────────── agency ─────────────────────────────

  it("deactivating the agency: impact counts, accounts suspended with sessions deleted (audited), content hidden", async () => {
    const impact = await PS.getPartnerImpact(db, admin, { kind: "agency", id: "seed_agency_1" });
    expect(impact).toMatchObject({ kind: "agency", active: true, accounts: 1 });
    expect(impact.items).toMatchObject({ tours: 2, travelProducts: 2 });
    expect(await code(PS.getPartnerImpact(db, agency1, { kind: "agency", id: "seed_agency_1" }))).toBe("FORBIDDEN");
    expect(await code(PS.getPartnerImpact(db, admin, { kind: "nope", id: "x" }))).toBe("KIND_INVALID");

    // favorite before deactivation
    await ME.addFavorite(db, customer, { type: "travel", id: "seed_travel_1" });
    const req = await reqWith(agency1.id, "AGENCY");
    expect((await SES.getSessionUser(req))?.id).toBe(agency1.id);
    expect(await pubIds("TRAVEL_PRODUCT")).toContain("seed_travel_1");
    expect(await pubIds("TOUR")).toContain("seed_tour_1");

    const r = (await AG.updateAgency(admin, "seed_agency_1", { active: false }, "ip")) as Awaited<ReturnType<typeof AG.updateAgency>> & { accountChange?: { suspended: number } };
    expect(r.accountChange).toEqual({ suspended: 1, restored: 0, notRestored: 0 });
    const a1 = await db.user.findUniqueOrThrow({ where: { id: agency1.id } });
    expect(a1.status).toBe("DISABLED");
    expect(a1.partnerSuspendedAt).not.toBeNull();
    expect(await db.session.count({ where: { userId: agency1.id } })).toBe(0);
    expect(await SES.getSessionUser(req)).toBeNull();
    expect(await db.auditLog.count({ where: { action: "user.partner_suspend", targetId: agency1.id } })).toBe(1);
    // the separately suspended account has no mark
    expect((await db.user.findUniqueOrThrow({ where: { id: agency2Id } })).partnerSuspendedAt).toBeNull();
    // full view flags the suspension
    expect(r.users.find((x) => x.id === agency1.id)?.partnerSuspended).toBe(true);

    // public lists / details
    expect(await pubIds("TRAVEL_PRODUCT")).not.toContain("seed_travel_1");
    expect(await pubIds("TRAVEL_PRODUCT", "lang=ko&tourId=seed_tour_1")).toEqual([]);
    expect(await pubIds("TOUR")).not.toContain("seed_tour_1");
    expect(await code(PUB.getPublicContent("TRAVEL_PRODUCT", "seed_travel_1", "ko", db))).toBe("NOT_FOUND");
    expect(await code(PUB.getPublicContent("TOUR", "seed_tour_1", "zh-CN", db))).toBe("NOT_FOUND");
    // inquiry refused
    expect(await code(INQ.submitInquiry({ wechatId: "wx_pd_tour2", consent: true, kind: "TOUR", targetId: "seed_travel_1", date: futureDay(5), people: 2 }, ctx(), db))).toBe("TARGET_NOT_FOUND");
    // favorites: not available, cannot be added again
    const fav = (await ME.listFavorites(db, customer, {})).items.find((x) => x.id === "seed_travel_1");
    expect(fav).toMatchObject({ available: false, item: null });
    expect(await code(ME.addFavorite(db, customer, { type: "travel", id: "seed_travel_1" }))).toBe("TARGET_NOT_FOUND");
    // public media of the tour → 404 for the public, still readable by ADMIN
    const { authorizeAnyMediaRead } = await import("@/server/content/media");
    const m = await db.media.findFirst({ where: { ownerType: "TOUR", ownerId: "seed_tour_1" } });
    if (m) {
      expect(await code(authorizeAnyMediaRead(null, m.id, db))).toBe("NOT_FOUND");
      expect((await authorizeAnyMediaRead(admin, m.id, db)).isPublic).toBe(false);
    }
    // admin content list badge; data itself untouched
    const { listContent } = await import("@/server/content/service");
    const rows = (await listContent(admin, "TRAVEL_PRODUCT", {} as never, db)).items as { id: string; status: string; partnerInactive: boolean }[];
    expect(rows.find((x) => x.id === "seed_travel_1")).toMatchObject({ status: "approved", partnerInactive: true });
    // no new active account for a stopped agency
    expect(await code(US.patchUser(admin, agency2Id, { status: "ACTIVE" }, "ip"))).toBe("AGENCY_INACTIVE");
    expect(await code(US.createStaffUser(admin, { role: "AGENCY", agencyId: "seed_agency_1", email: "pd-new@m15.local", password: "Strong-pass-9431!", name: "새 직원" }, "ip"))).toBe("AGENCY_INACTIVE");
  });

  it("session check rejects an AGENCY user of an inactive agency even if the account was left ACTIVE", async () => {
    await db.user.update({ where: { id: agency1.id }, data: { status: "ACTIVE" } });
    const req = await reqWith(agency1.id, "AGENCY");
    expect(await SES.getSessionUser(req)).toBeNull();
    await db.user.update({ where: { id: agency1.id }, data: { status: "DISABLED" } });
    await db.session.deleteMany({ where: { userId: agency1.id } });
  });

  it("re-activating the agency restores only the accounts it suspended and brings the content back", async () => {
    const r = (await AG.updateAgency(admin, "seed_agency_1", { active: true }, "ip")) as { accountChange?: { restored: number } };
    expect(r.accountChange).toMatchObject({ restored: 1 });
    const a1 = await db.user.findUniqueOrThrow({ where: { id: agency1.id } });
    expect(a1.status).toBe("ACTIVE");
    expect(a1.partnerSuspendedAt).toBeNull();
    expect((await db.user.findUniqueOrThrow({ where: { id: agency2Id } })).status).toBe("DISABLED");
    expect(await db.auditLog.count({ where: { action: "user.partner_restore", targetId: agency1.id } })).toBe(1);
    expect(await pubIds("TRAVEL_PRODUCT")).toContain("seed_travel_1");
    expect(await pubIds("TOUR")).toContain("seed_tour_1");
    expect(await code(PUB.getPublicContent("TRAVEL_PRODUCT", "seed_travel_1", "ko", db))).toBeNull();
    expect(await code(INQ.submitInquiry({ wechatId: "wx_pd_tour3", consent: true, kind: "TOUR", targetId: "seed_travel_1", date: futureDay(5), people: 2 }, ctx(), db))).toBeNull();
  });

  it("an ADMIN status change clears the mark: re-activation does not undo the ADMIN decision", async () => {
    await AG.updateAgency(admin, "seed_agency_1", { active: false }, "ip");
    expect((await db.user.findUniqueOrThrow({ where: { id: agency1.id } })).partnerSuspendedAt).not.toBeNull();
    await US.patchUser(admin, agency1.id, { status: "DISABLED" }, "ip");
    expect((await db.user.findUniqueOrThrow({ where: { id: agency1.id } })).partnerSuspendedAt).toBeNull();
    await AG.updateAgency(admin, "seed_agency_1", { active: true }, "ip");
    expect((await db.user.findUniqueOrThrow({ where: { id: agency1.id } })).status).toBe("DISABLED");
    await US.patchUser(admin, agency1.id, { status: "ACTIVE" }, "ip");
    expect((await db.user.findUniqueOrThrow({ where: { id: agency1.id } })).status).toBe("ACTIVE");
  });

  // ───────────────────────────── office ─────────────────────────────

  it("deactivating the office suspends its brokers and hides its listings; re-activation restores both", async () => {
    const broker1 = await u("broker1@m15.local");
    const broker2 = await u("broker2@m15.local");
    const before = (await LS.listPublicListings({ sec: "estate", lang: "ko", take: 50 })).items.map((x) => x!.id);
    expect(before).toContain("seed_e1");
    const impact = await PS.getPartnerImpact(db, admin, { kind: "office", id: "seed_office_1" });
    expect(impact.accounts).toBe(2);
    expect(impact.items.listings).toBeGreaterThan(0);

    const r = (await OF.updateOffice(admin, "seed_office_1", { active: false }, "ip")) as { accountChange?: { suspended: number } };
    expect(r.accountChange?.suspended).toBe(2);
    for (const b of [broker1, broker2]) {
      const x = await db.user.findUniqueOrThrow({ where: { id: b.id } });
      expect(x.status).toBe("DISABLED");
      expect(x.partnerSuspendedAt).not.toBeNull();
    }
    expect((await LS.listPublicListings({ sec: "estate", lang: "ko", take: 50 })).items.map((x) => x!.id)).not.toContain("seed_e1");
    expect((await LS.listPublicListings({ sec: "rent", lang: "zh-CN", take: 50 })).items.map((x) => x!.id)).not.toContain("seed_r1");
    expect(await code(LS.getPublicListing("seed_e1", "ko"))).toBe("NOT_FOUND");
    expect(await code(INQ.submitInquiry({ wechatId: "wx_pd_est1", consent: true, kind: "ESTATE", listingId: "seed_e1" }, ctx(), db))).toBe("LISTING_NOT_FOUND");
    // listing media are not public
    const { authorizeMediaRead } = await import("@/server/media/service");
    const lm = await db.media.findFirst({ where: { ownerType: "LISTING", listingId: "seed_e1" } });
    if (lm) expect(await code(authorizeMediaRead(null, lm.id))).toBe("NOT_FOUND");
    // admin list flag
    const rows = (await LS.listListings(admin, { sec: "estate" })).items;
    expect(rows.find((x) => x.id === "seed_e1")?.officeActive).toBe(false);
    // defence in depth: a BROKER actor object that knows its office is inactive gets nothing
    const own = await import("@/server/rbac/ownership");
    expect(own.listingScope({ ...broker1, partnerActive: false })).toEqual({ id: "__none__" });

    const back = (await OF.updateOffice(admin, "seed_office_1", { active: true }, "ip")) as { accountChange?: { restored: number } };
    expect(back.accountChange?.restored).toBe(2);
    expect((await db.user.findUniqueOrThrow({ where: { id: broker1.id } })).status).toBe("ACTIVE");
    expect((await LS.listPublicListings({ sec: "estate", lang: "ko", take: 50 })).items.map((x) => x!.id)).toContain("seed_e1");
    expect(await code(LS.getPublicListing("seed_e1", "ko"))).toBeNull();
  });

  // ───────────────────────────── supplier ─────────────────────────────

  it("deactivating a supplier hides the shop items bought from it (lists, detail, inquiry, order) until re-activated", async () => {
    const s = await SUP.createSupplier(db, admin, { name: "시험 공급자(가짜)" }, "ip");
    await db.shopItem.update({ where: { id: "seed_shop_x5" }, data: { purchaseSource: "SUPPLIER", shopSupplierId: s.id, unitCost: BigInt(10_000) } });
    expect(await pubIds("SHOP_ITEM")).toContain("seed_shop_x5");
    const impact = await PS.getPartnerImpact(db, admin, { kind: "supplier", id: s.id });
    expect(impact).toMatchObject({ accounts: 0, items: { shopItems: 1 } });

    await SUP.updateSupplier(db, admin, s.id, { active: false }, "ip");
    expect(await pubIds("SHOP_ITEM")).not.toContain("seed_shop_x5");
    expect(await pubIds("SHOP_ITEM", "lang=zh-CN&cat=living")).not.toContain("seed_shop_x5");
    expect(await pubIds("SHOP_ITEM")).toContain("seed_shop_x3"); // own stock / no supplier: still public
    expect(await code(PUB.getPublicContent("SHOP_ITEM", "seed_shop_x5", "zh-CN", db))).toBe("NOT_FOUND");
    expect(await code(INQ.submitInquiry({ wechatId: "wx_pd_shop1", consent: true, kind: "SHOP", targetId: "seed_shop_x5" }, ctx(), db))).toBe("TARGET_NOT_FOUND");
    const { createOrder } = await import("@/server/commerce/orders");
    // the platform can still sell the remaining stock (ADMIN order); the supplier is still owed the frozen cost
    const o = await createOrder(db, admin, { kind: "SHOP", itemId: "seed_shop_x5" }, "ip");
    const row = await db.order.findUniqueOrThrow({ where: { id: o.order.id }, select: { shopSupplierId: true, unitCost: true } });
    expect(row).toEqual({ shopSupplierId: s.id, unitCost: BigInt(10_000) });
    const { listContent } = await import("@/server/content/service");
    const rows = (await listContent(admin, "SHOP_ITEM", {} as never, db)).items as { id: string; partnerInactive: boolean }[];
    expect(rows.find((x) => x.id === "seed_shop_x5")?.partnerInactive).toBe(true);
    expect(rows.find((x) => x.id === "seed_shop_x3")?.partnerInactive).toBe(false);

    await SUP.updateSupplier(db, admin, s.id, { active: true }, "ip");
    expect(await pubIds("SHOP_ITEM")).toContain("seed_shop_x5");
    expect(await code(PUB.getPublicContent("SHOP_ITEM", "seed_shop_x5", "zh-CN", db))).toBeNull();
  });
});
