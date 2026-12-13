/**
 * Broker / approval workflow fixes (2026-12-13) — DB integration against a THROWAWAY database (migrate deploy + db seed).
 * Skipped unless M15_TEST_DATABASE_URL is set. NOT idempotent: run against a freshly seeded database.
 *  - BROKER API responses never contain the customer's full WeChat ID / phone
 *  - BROKER cannot close an inquiry whose contract awaits the operator's confirmation
 *  - platform-wide rent counter only for ADMIN; 번역 검수 대기 filter; approval queue knows the zh-CN state
 *  - listing price hard minimum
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

d("broker workflow fixes — DB", () => {
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let admin: Actor, broker1: Actor, interp: Actor;
  let inq: typeof import("@/server/inquiries/service");
  let subs: typeof import("@/server/contracts/submissions");
  let listings: typeof import("@/server/listings/service");
  let content: typeof import("@/server/content/service");
  const WECHAT = "secretwx_9876";
  const PHONE = "010-2345-6789";

  beforeAll(async () => {
    db = (await import("@/server/db")).getDb();
    inq = await import("@/server/inquiries/service");
    subs = await import("@/server/contracts/submissions");
    listings = await import("@/server/listings/service");
    content = await import("@/server/content/service");
    (await import("@/server/translate/jobs")).setTranslationScheduler(() => {});
    const u = async (email: string) => {
      const x = await db.user.findUniqueOrThrow({ where: { email } });
      return { id: x.id, role: x.role, officeId: x.officeId, storeId: x.storeId } as Actor;
    };
    admin = await u("admin@m15.local");
    broker1 = await u("broker1@m15.local");
    interp = await u("interp1@m15.local");
    await db.inquiry.update({ where: { id: "seed_inq_1" }, data: { wechatId: WECHAT, phone: PHONE } });
  });
  afterAll(async () => {
    await db?.$disconnect();
  });

  it("BROKER list / detail never carry the full WeChat ID or phone; ADMIN / INTERPRETER do", async () => {
    const list = await inq.listInquiries(broker1, {} as never);
    expect(list.items.some((i) => i.id === "seed_inq_1")).toBe(true);
    const det = await inq.getInquiry(broker1, "seed_inq_1", "ip");
    for (const body of [JSON.stringify(list), JSON.stringify(det)]) {
      expect(body).not.toContain(WECHAT);
      expect(body).not.toContain("2345-6789");
    }
    expect(det).toMatchObject({ wechatId: "se******76", phone: "***-****-6789", contactMasked: true });
    const patched = await inq.patchInquiry(broker1, "seed_inq_1", { staffMemo: "메모" }, "ip");
    expect(JSON.stringify(patched)).not.toContain(WECHAT);
    expect(await inq.getInquiry(admin, "seed_inq_1", "ip")).toMatchObject({ wechatId: WECHAT, phone: PHONE, contactMasked: false });
    expect(await inq.getInquiry(interp, "seed_inq_1", "ip")).toMatchObject({ wechatId: WECHAT, contactMasked: false });
  });

  it("BROKER cannot close while the contract awaits confirmation (server + UI hint); after a rejection it can", async () => {
    expect((await inq.getInquiry(broker1, "seed_inq_1", "ip")).allowedTransitions).toContain("CLOSED");
    const body = { dealKind: "LEASE", contractDate: "2026-12-10", deposit: 1_000_000, monthlyRent: 850_000, leaseStart: "2026-12-15", leaseEnd: "2027-03-15", adFeeAmount: 300_000 };
    await subs.submitContract(db, broker1, "seed_inq_1", body);
    expect((await inq.getInquiry(broker1, "seed_inq_1", "ip")).allowedTransitions).not.toContain("CLOSED");
    expect(await code(inq.patchInquiry(broker1, "seed_inq_1", { status: "CLOSED" }, "ip"))).toBe("CONTRACT_AWAITING_CONFIRMATION");
    expect((await db.inquiry.findUniqueOrThrow({ where: { id: "seed_inq_1" } })).status).toBe("CONTACTED");
    // ADMIN keeps 종료
    expect((await inq.getInquiry(admin, "seed_inq_1", "ip")).allowedTransitions).toContain("CLOSED");
    await subs.rejectContractSubmission(db, admin, "seed_inq_1", { reason: "사본 필요" });
    const closed = await inq.patchInquiry(broker1, "seed_inq_1", { status: "CLOSED" }, "ip");
    expect(closed.status).toBe("CLOSED");
  });

  it("platform-wide rent counter: ADMIN only; brokers get only rentFull", async () => {
    const b = await listings.listListings(broker1, {});
    expect(b.rentCount).toBeNull();
    expect(b.rentMax).toBeNull();
    expect(typeof b.rentFull).toBe("boolean");
    const a = await listings.listListings(admin, {});
    expect(a.rentCount).toBeGreaterThan(0);
    expect(a.rentMax).toBeGreaterThan(0);
    expect(a.rentFull).toBe(a.rentCount! >= a.rentMax!);
  });

  it("번역 검수 대기 filter (zh=todo) and the approval queue's zhPublished", async () => {
    const created = await listings.createListing(broker1, { sec: "rent" }, "ip");
    const todo = await listings.listListings(admin, { zh: "todo", take: 100 });
    expect(todo.items.some((i) => i.id === created.id)).toBe(true);
    expect(todo.items.every((i) => i.zhReviewStatus !== "published" || i.zhStale)).toBe(true);
    const published = await db.listingI18n.findFirst({ where: { lang: "zh_CN", reviewStatus: "published", sourceChangedAt: null }, select: { listingId: true } });
    if (published) expect(todo.items.some((i) => i.id === published.listingId)).toBe(false);
    // the approval queue tells whether customers will actually see an item once approved
    await db.listing.update({ where: { id: created.id }, data: { status: "pending", submittedAt: new Date() } });
    const q = await content.approvalQueue(admin);
    const item = q.items.find((i) => i.id === created.id);
    expect(item).toMatchObject({ type: "LISTING", zhPublished: false });
    expect(q.items.every((i) => typeof i.zhPublished === "boolean")).toBe(true);
  });

  it("listing price hard minimum (1 – 9,999원 → 400 VALIDATION)", async () => {
    const created = await listings.createListing(broker1, { sec: "rent" }, "ip");
    expect(await code(listings.updateListing(broker1, created.id, { legal: { rent: 50 } }, "ip"))).toBe("ZodError");
    const ok = await listings.updateListing(broker1, created.id, { legal: { rent: 500_000, deposit: 0 } }, "ip");
    expect(ok.legal).toMatchObject({ rent: 500_000, deposit: 0 });
  });
});
