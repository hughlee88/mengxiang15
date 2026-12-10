/**
 * Customer feed (design pass 2): 可租1个月 filter (minMonths ≤ 1, combined with area), 已登记中介 badge flag (boolean only),
 * 相似房源 selection, and the ADMIN-only 참고 이미지 flag on media (audited, shown in the public payload).
 * Runs against a THROWAWAY database after `prisma migrate deploy` + `prisma db seed`. Skipped unless M15_TEST_DATABASE_URL:
 *   M15_TEST_DATABASE_URL=postgresql://…/m15_test_xxx npx vitest run tests/unit/public-feed-db.test.ts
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
    throw e;
  }
}

d("public feed — DB", () => {
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let svc: typeof import("@/server/listings/service");
  let media: typeof import("@/server/media/service");
  let admin: Actor, broker1: Actor;
  const tag = `pf${Date.now().toString(36)}`;
  const ids: Record<string, string> = {};
  let okOffice = "", phOffice = "";

  async function mk(key: string, officeId: string, area: "yeon" | "nohyeong" | "other", minMonths: number | null, approvedAt: Date) {
    const { nextListingNo } = await import("@/server/listings/number");
    const l = await db.listing.create({
      data: {
        id: `${tag}_${key}`, listingNo: await nextListingNo(db, "rent"), sec: "rent", area, officeId, status: "approved", createdBy: admin.id,
        approvedAt, approvedBy: admin.id, firstApprovedAt: approvedAt, minMonths, rent: BigInt(800000), deposit: BigInt(1000000), dealType: "MONTHLY",
        rooms: 1, areaM2: "24.5", floor: "3층",
      },
    });
    await db.listingI18n.create({ data: { listingId: l.id, lang: "ko", title: `${tag} ${key}`, desc: "", tags: ["샘플", "취사 가능"], source: "original", reviewStatus: "draft" } });
    ids[key] = l.id;
    return l;
  }
  const mine = (items: ({ id: string } | null)[]) => items.filter((x): x is { id: string } => !!x && x.id.startsWith(tag)).map((x) => x.id);

  beforeAll(async () => {
    db = (await import("@/server/db")).getDb();
    svc = await import("@/server/listings/service");
    media = await import("@/server/media/service");
    const u = async (email: string) => {
      const x = await db.user.findUniqueOrThrow({ where: { email } });
      return { id: x.id, role: x.role, officeId: x.officeId, storeId: x.storeId, agencyId: x.agencyId, partnerId: x.partnerId } as Actor;
    };
    admin = await u("admin@m15.local");
    broker1 = await u("broker1@m15.local");
    okOffice = (await db.brokerOffice.create({ data: { name: `${tag} 등록 사무소`, regNo: "제50110-2026-00123호", tel: "064-000-0000", addr: "제주시", brokerName: "홍길동" } })).id;
    phOffice = (await db.brokerOffice.create({ data: { name: `${tag} 확인 사무소`, regNo: "확인 중", tel: "", addr: "제주시", brokerName: "" } })).id;
    const t0 = Date.now();
    await mk("a", okOffice, "yeon", 1, new Date(t0 - 5000));
    await mk("b", okOffice, "yeon", 3, new Date(t0 - 4000));
    await mk("c", phOffice, "nohyeong", 1, new Date(t0 - 3000));
    await mk("d", okOffice, "yeon", null, new Date(t0 - 2000));
    await mk("e", okOffice, "yeon", 2, new Date(t0 - 1000));
  });
  afterAll(async () => {
    if (db) {
      await db.listing.deleteMany({ where: { id: { startsWith: tag } } });
      await db.brokerOffice.deleteMany({ where: { id: { in: [okOffice, phOffice].filter(Boolean) } } });
      await db.$disconnect();
    }
  });

  it("可租1个月: oneMonth keeps minMonths ≤ 1 only and combines with the area filter", async () => {
    const all = await svc.listPublicListings({ sec: "rent", lang: "ko", take: 50 });
    expect(mine(all.items).sort()).toEqual([ids.a, ids.b, ids.c, ids.d, ids.e].sort());
    const one = await svc.listPublicListings({ sec: "rent", lang: "ko", take: 50, oneMonth: true });
    expect(mine(one.items).sort()).toEqual([ids.a, ids.c].sort());
    for (const it of one.items) expect(it!.minMonths).toBeLessThanOrEqual(1);
    const yeon = await svc.listPublicListings({ sec: "rent", lang: "ko", take: 50, oneMonth: true, area: "yeon" });
    expect(mine(yeon.items)).toEqual([ids.a]);
    for (const it of yeon.items) expect(it!.area).toBe("yeon");
  });

  it("feed card: badge flag only for an active office with a real number; no registration number; sample tags hidden", async () => {
    const { items } = await svc.listPublicListings({ sec: "rent", lang: "ko", take: 50 });
    const a = items.find((x) => x?.id === ids.a)!;
    const c = items.find((x) => x?.id === ids.c)!;
    expect(a.officeVerified).toBe(true);
    expect(c.officeVerified).toBe(false);
    expect(JSON.stringify(a)).not.toContain("50110-2026-00123");
    expect(a.text.tags).toEqual(["취사 가능"]);
    expect(a.facts).toMatchObject({ rooms: 1, areaM2: 24.5, floor: "3층" });
    // 거래 중단 (2026-12-10): a stopped office's listings are no longer public at all (before: shown without the badge)
    await db.brokerOffice.update({ where: { id: okOffice }, data: { active: false } });
    try {
      expect(await code(svc.getPublicListing(ids.a!, "ko"))).toBe("NOT_FOUND");
      expect(mine((await svc.listPublicListings({ sec: "rent", lang: "ko", take: 50 })).items)).toEqual([ids.c]);
    } finally {
      await db.brokerOffice.update({ where: { id: okOffice }, data: { active: true } });
    }
    expect((await svc.getPublicListing(ids.a!, "ko")).officeVerified).toBe(true);
  });

  it("相似房源: same section, current excluded, same area first then the closest minimum period", async () => {
    const sim = await svc.listSimilarPublicListings({ id: ids.b!, sec: "rent", area: "yeon", minMonths: 3 }, "ko", 3);
    expect(sim.map((x) => x.id)).not.toContain(ids.b);
    expect(sim.length).toBe(3);
    for (const x of sim) expect(x.area).toBe("yeon");
    // yeon candidates: e (2 months, gap 1) beats a (1 month, gap 2); d (unknown) comes after known periods
    expect(sim[0]!.id).toBe(ids.e);
  });

  it("참고 이미지: ADMIN-only toggle, audited, visible in the public payload", async () => {
    const m = await db.media.create({
      data: { listingId: ids.a, ownerType: "LISTING", ownerId: ids.a!, category: "room", kind: "photo", storageKey: `test/${tag}/r.jpg`, mime: "image/jpeg", sizeBytes: 10, processStatus: "ready", uploadedBy: admin.id },
    });
    expect(await code(media.patchListingMedia(broker1, ids.a!, m.id, { isReference: true }, "ip"))).toBe("FORBIDDEN");
    expect(await code(media.patchListingMedia(admin, ids.a!, m.id, { isReference: "yes" }, "ip"))).toBe("VALIDATION");
    const staff = await media.patchListingMedia(admin, ids.a!, m.id, { isReference: true }, "ip");
    expect(staff.media.find((x) => x.id === m.id)?.isReference).toBe(true);
    const audit = await db.auditLog.findFirst({ where: { targetId: ids.a, action: "listing.media.edit" }, orderBy: [{ at: "desc" }, { id: "desc" }] });
    expect(audit?.before).toMatchObject({ id: m.id, isReference: false });
    expect(audit?.after).toMatchObject({ id: m.id, isReference: true });
    const pub = await svc.getPublicListing(ids.a!, "ko");
    expect(pub.media.find((x) => x.id === m.id)?.isReference).toBe(true);
    // same value again: no-op, no error
    expect(await code(media.patchListingMedia(admin, ids.a!, m.id, { isReference: true }, "ip"))).toBeNull();
  });
});
