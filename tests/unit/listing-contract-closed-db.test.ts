/**
 * 계약 완료(비공개) listing state (owner decision 2026-12-13) — DB integration against a THROWAWAY database (migrate deploy
 * + db seed). Skipped unless M15_TEST_DATABASE_URL is set. NOT idempotent: run against a freshly seeded database.
 *  - BROKER of the office / ADMIN only (other office → 404, INTERPRETER → 403); first one wins, second press = no-op
 *  - off every customer query (feed, detail, favorites, new inquiries) while approval + translations are kept
 *  - 다시 공개 restores visibility with the same translations and without re-approval; audited (who / when)
 *  - approval queue / to-do never count it; it does not count toward the active rent limit (relist checks it again)
 */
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
    if (e instanceof Error) return e.constructor.name;
    throw e;
  }
}

const futureDay = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

d("listing 계약 완료(비공개) — DB", () => {
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let admin: Actor, broker1: Actor, interp: Actor, otherBroker: Actor, customer: Actor;
  let L: typeof import("@/server/listings/service");
  let INQ: typeof import("@/server/inquiries/service");
  let ME: typeof import("@/server/commerce/me");
  let TODO: typeof import("@/server/ops/todo");
  let CONTENT: typeof import("@/server/content/service");
  let SUBS: typeof import("@/server/contracts/submissions");
  let SET: typeof import("@/server/settings");
  const ID = "seed_r2";
  let seq = 0;

  const publicIds = async (lang: "zh-CN" | "ko") => (await L.listPublicListings({ sec: "rent", lang, take: 50 })).items.map((x) => x!.id);
  const i18nRows = async () =>
    (await db.listingI18n.findMany({ where: { listingId: ID }, orderBy: { lang: "asc" } })).map((r) => ({
      lang: r.lang, title: r.title, desc: r.desc, tags: r.tags, fields: r.fields, reviewStatus: r.reviewStatus, sourceChangedAt: r.sourceChangedAt, updatedAt: r.updatedAt.toISOString(),
    }));
  const rentBody = () => ({ kind: "RENT", listingId: ID, wechatId: `wx_cc${++seq}`, moveIn: futureDay(10), stayDays: 60, people: 1, consent: true });

  beforeAll(async () => {
    db = (await import("@/server/db")).getDb();
    L = await import("@/server/listings/service");
    INQ = await import("@/server/inquiries/service");
    ME = await import("@/server/commerce/me");
    TODO = await import("@/server/ops/todo");
    CONTENT = await import("@/server/content/service");
    SUBS = await import("@/server/contracts/submissions");
    SET = await import("@/server/settings");
    (await import("@/server/translate/jobs")).setTranslationScheduler(() => {});
    const u = async (email: string) => {
      const x = await db.user.findUniqueOrThrow({ where: { email } });
      return { id: x.id, role: x.role, officeId: x.officeId, storeId: x.storeId } as Actor;
    };
    admin = await u("admin@m15.local");
    broker1 = await u("broker1@m15.local");
    interp = await u("interp1@m15.local");
    const ob = await db.user.create({ data: { email: `cc_other_${Date.now()}@m15.local`, role: "BROKER", officeId: "seed_office_2", name: "cc other" } });
    otherBroker = { id: ob.id, role: "BROKER", officeId: "seed_office_2" } as Actor;
    const c = await db.user.findFirstOrThrow({ where: { role: "CUSTOMER" } });
    customer = { id: c.id, role: "CUSTOMER" } as Actor;
  });
  afterAll(async () => {
    await db?.$disconnect();
  });

  it("who: other office broker refused (404), INTERPRETER 403, hidden / draft listings cannot be closed", async () => {
    expect(await code(L.transitionListing(otherBroker, ID, "close_contract", undefined, "ip"))).toBe("NOT_FOUND");
    expect(await code(L.transitionListing(interp, ID, "close_contract", undefined, "ip"))).toBe("FORBIDDEN");
    expect(await code(L.transitionListing(admin, "seed_r5_pending", "close_contract", undefined, "ip"))).toBe("INVALID_TRANSITION");
    expect(await code(L.transitionListing(admin, ID, "relist", undefined, "ip"))).toBe(null); // approved → no-op notice
    expect((await db.listing.findUniqueOrThrow({ where: { id: ID } })).status).toBe("approved");
  });

  it("close: hidden from every customer query; approval + translations kept; idempotent; audited; not in approval queue", async () => {
    await ME.addFavorite(db, customer, { type: "listing", id: ID });
    expect((await ME.listFavorites(db, customer, { lang: "zh-CN" })).items.find((f: { id: string }) => f.id === ID)).toMatchObject({ available: true });
    const before = await db.listing.findUniqueOrThrow({ where: { id: ID } });
    const i18nBefore = await i18nRows();
    const todoBefore = (await TODO.opsTodo(admin)).approvals;
    const rentBefore = (await L.listListings(admin, {})).rentCount!;
    expect(await publicIds("zh-CN")).toContain(ID);

    const r = await L.transitionListing(broker1, ID, "close_contract", undefined, "ip");
    expect(r).toMatchObject({ status: "contracted", changed: true, notice: null });
    expect(r.contractClosedAt).not.toBeNull();
    const after = await db.listing.findUniqueOrThrow({ where: { id: ID } });
    expect(after).toMatchObject({ status: "contracted", approvedAt: before.approvedAt, approvedBy: before.approvedBy, firstApprovedAt: before.firstApprovedAt, contractClosedBy: broker1.id });
    expect(await i18nRows()).toEqual(i18nBefore);

    // second press (ADMIN this time): no-op with a message, no second audit row
    const again = await L.transitionListing(admin, ID, "close_contract", undefined, "ip");
    expect(again).toMatchObject({ status: "contracted", changed: false });
    expect(again.notice).toContain("이미");
    const logs = await db.auditLog.findMany({ where: { targetId: ID, action: "listing.close_contract" } });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ actorId: broker1.id, actorRole: "BROKER", before: { status: "approved" }, after: { status: "contracted" } });

    // customers: feed (both languages), detail, similar, favorites, new inquiries
    expect(await publicIds("zh-CN")).not.toContain(ID);
    expect(await publicIds("ko")).not.toContain(ID);
    expect(await code(L.getPublicListing(ID, "zh-CN"))).toBe("NOT_FOUND");
    const fav = (await ME.listFavorites(db, customer, { lang: "zh-CN" })).items.find((f: { id: string }) => f.id === ID);
    expect(fav).toMatchObject({ available: false });
    expect(await code(INQ.submitInquiry(rentBody(), { visitorId: null, userId: null, ip: "9.9.9.9" }))).toBe("LISTING_NOT_FOUND");

    // staff: approval queue / to-do unchanged; the status filter finds it; active rent count one lower
    expect((await TODO.opsTodo(admin)).approvals).toBe(todoBefore);
    expect((await CONTENT.approvalQueue(admin)).items.some((i) => i.id === ID)).toBe(false);
    expect((await L.listListings(broker1, { status: "contracted" })).items.map((x) => x.id)).toEqual([ID]);
    expect((await L.listListings(admin, {})).rentCount).toBe(rentBefore - 1);
  });

  it("relist: rent limit applies again; then back to public with the same translations, no re-approval; idempotent", async () => {
    const i18nBefore = await i18nRows();
    const before = await db.listing.findUniqueOrThrow({ where: { id: ID } });
    const active = (await L.listListings(admin, {})).rentCount!;
    await SET.setSetting(db, "listing.rent.maxCount", active, admin, { reason: "테스트" });
    expect(await code(L.transitionListing(broker1, ID, "relist", undefined, "ip"))).toBe("RENT_LIMIT");
    await SET.setSetting(db, "listing.rent.maxCount", 100, admin, { reason: "테스트 복구" });

    expect(await code(L.transitionListing(otherBroker, ID, "relist", undefined, "ip"))).toBe("NOT_FOUND");
    const r = await L.transitionListing(broker1, ID, "relist", undefined, "ip");
    expect(r).toMatchObject({ status: "approved", changed: true, contractClosedAt: null });
    const after = await db.listing.findUniqueOrThrow({ where: { id: ID } });
    expect(after).toMatchObject({ approvedAt: before.approvedAt, approvedBy: before.approvedBy, submittedAt: before.submittedAt, contractClosedAt: null, contractClosedBy: null });
    expect(await i18nRows()).toEqual(i18nBefore);
    expect(await publicIds("zh-CN")).toContain(ID);
    expect((await L.getPublicListing(ID, "zh-CN")).id).toBe(ID);
    expect((await ME.listFavorites(db, customer, { lang: "zh-CN" })).items.find((f: { id: string }) => f.id === ID)).toMatchObject({ available: true });
    expect(await db.auditLog.count({ where: { targetId: ID, action: "listing.relist", actorId: broker1.id } })).toBe(1);
    expect(await db.auditLog.count({ where: { targetId: ID, action: { in: ["listing.approve", "listing.submit"] } } })).toBe(0);

    const again = await L.transitionListing(admin, ID, "relist", undefined, "ip");
    expect(again).toMatchObject({ status: "approved", changed: false });
    expect(again.notice).toContain("이미");
  });

  it("concurrent presses: exactly one change, the other gets the no-op answer", async () => {
    const rs = await Promise.all([L.transitionListing(broker1, ID, "close_contract", undefined, "ip"), L.transitionListing(admin, ID, "close_contract", undefined, "ip")]);
    expect(rs.filter((x) => x.changed)).toHaveLength(1);
    expect(rs.every((x) => x.status === "contracted")).toBe(true);
    await L.transitionListing(admin, ID, "relist", undefined, "ip");
  });

  it("contract page shortcut: needs a submitted contract (not confirmed), sets contracted (first one wins)", async () => {
    const created = await INQ.submitInquiry({ ...rentBody(), listingId: "seed_r3" }, { visitorId: null, userId: null, ip: "9.9.9.9" });
    const inquiryId = created.inquiry.id;
    expect(await code(SUBS.takeDownListingAfterContract(db, broker1, inquiryId))).toBe("CONTRACT_REQUIRED");
    const body = { dealKind: "LEASE", contractDate: futureDay(-1), deposit: 1_000_000, monthlyRent: 850_000, leaseStart: futureDay(5), leaseEnd: futureDay(100), adFeeAmount: 300_000 };
    await SUBS.submitContract(db, broker1, inquiryId, body);
    expect(await code(SUBS.takeDownListingAfterContract(db, otherBroker, inquiryId))).toBe("NOT_FOUND");
    const r = await SUBS.takeDownListingAfterContract(db, admin, inquiryId, "ip");
    expect(r).toMatchObject({ listingId: "seed_r3", status: "contracted", alreadyDown: false });
    expect((await SUBS.takeDownListingAfterContract(db, broker1, inquiryId, "ip"))).toMatchObject({ status: "contracted", alreadyDown: true });
    // inquiry detail shows the listing state for the shortcut button
    expect((await INQ.getInquiry(broker1, inquiryId, "ip")).listing).toMatchObject({ id: "seed_r3", status: "contracted" });
    expect((await db.listing.findUniqueOrThrow({ where: { id: "seed_r3" } })).approvedAt).not.toBeNull();
    // withdraw still works from contracted (→ draft, approval cleared)
    await L.transitionListing(broker1, "seed_r3", "withdraw", undefined, "ip");
    expect(await db.listing.findUniqueOrThrow({ where: { id: "seed_r3" } })).toMatchObject({ status: "draft", approvedAt: null, contractClosedAt: null });
  });

  it("a broker edit needing re-approval moves a contracted listing to 승인 대기 (and out of contracted)", async () => {
    await L.transitionListing(broker1, ID, "close_contract", undefined, "ip");
    await L.updateListing(broker1, ID, { terms: { minMonths: 3 } }, "ip");
    const l = await db.listing.findUniqueOrThrow({ where: { id: ID } });
    expect(l).toMatchObject({ status: "pending", contractClosedAt: null, approvedAt: null });
  });
});
