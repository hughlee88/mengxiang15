/**
 * Optional external link (linkUrl) on 제휴 상점 / 쇼핑 상품 / 관광지 / 여행 상품 / 여행사 / 부동산 물건:
 * validation through the services, staff + customer reads, audit, and the same re-approval rule as the other
 * non-text fields of each entity (supplier / broker edit of published data → pending; ADMIN edit keeps the status).
 * Runs against a THROWAWAY database after `prisma migrate deploy` + `prisma db seed`. Skipped unless M15_TEST_DATABASE_URL:
 *   M15_TEST_DATABASE_URL=postgresql://…/m15_test_xxx npx vitest run tests/unit/external-links-db.test.ts
 */
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiError } from "@/server/errors";
import type { Actor } from "@/server/rbac/ownership";

const URL = process.env.M15_TEST_DATABASE_URL;
const d = URL ? describe : describe.skip;
let storageDir = "";
if (URL) process.env.DATABASE_URL = URL;

async function code(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    if (e instanceof ApiError) return e.code;
    if (e && typeof e === "object" && "name" in e && (e as Error).name === "ZodError") return "ZOD";
    throw e;
  }
}

let seq = 0;

d("external links — DB", () => {
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let admin: Actor, seller1: Actor, broker1: Actor, agencyUser: Actor, advertiser: Actor;
  let agencyId = "";
  let svc: {
    content: typeof import("@/server/content/service");
    pub: typeof import("@/server/content/public");
    agencies: typeof import("@/server/agencies");
    listings: typeof import("@/server/listings/service");
    jobs: typeof import("@/server/translate/jobs");
  };
  const addPhoto = (ownerType: string, ownerId: string) =>
    db.media.create({ data: { ownerType: ownerType as never, ownerId, category: "photo", kind: "photo", storageKey: `test/${ownerId}/${Date.now()}-${++seq}.jpg`, mime: "image/jpeg", sizeBytes: 10, processStatus: "ready", uploadedBy: admin.id } });
  const lastAudit = (targetId: string) => db.auditLog.findFirst({ where: { targetId }, orderBy: [{ at: "desc" }, { id: "desc" }] });

  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(os.tmpdir(), "m15-links-storage-"));
    process.env.STORAGE_DIR = storageDir;
    db = (await import("@/server/db")).getDb();
    svc = {
      content: await import("@/server/content/service"),
      pub: await import("@/server/content/public"),
      agencies: await import("@/server/agencies"),
      listings: await import("@/server/listings/service"),
      jobs: await import("@/server/translate/jobs"),
    };
    svc.jobs.setTranslationScheduler(() => {});
    const u = async (email: string) => {
      const x = await db.user.findUniqueOrThrow({ where: { email } });
      return { id: x.id, role: x.role, officeId: x.officeId, storeId: x.storeId, agencyId: x.agencyId, partnerId: x.partnerId } as Actor;
    };
    admin = await u("admin@m15.local");
    seller1 = await u("seller1@m15.local");
    broker1 = await u("broker1@m15.local");
  });
  afterAll(async () => {
    await db?.$disconnect();
    if (storageDir) await rm(storageDir, { recursive: true, force: true });
  });

  it("여행사: ADMIN sets / clears the link (normalized, audited); bad URLs refused; customers see it with the agency", async () => {
    expect(await code(svc.agencies.createAgency(admin, { name: "링크 여행사", linkUrl: "javascript:alert(1)" }, "ip"))).toBe("ZOD");
    const a = await svc.agencies.createAgency(admin, { name: "링크 여행사", nameZh: "链接旅行社", linkUrl: " https://Agency.Example.com/home " }, "ip");
    agencyId = a.id;
    expect(a.linkUrl).toBe("https://agency.example.com/home");
    expect(await code(svc.agencies.updateAgency(admin, a.id, { linkUrl: "https://user:pw@agency.example.com/" }, "ip"))).toBe("ZOD");
    const cleared = await svc.agencies.updateAgency(admin, a.id, { linkUrl: "" }, "ip");
    expect(cleared.linkUrl).toBeNull();
    const audit = await lastAudit(a.id);
    expect(audit?.action).toBe("agency.update");
    expect(JSON.stringify(audit?.after)).toContain('"linkUrl":null');
    await svc.agencies.updateAgency(admin, a.id, { linkUrl: "http://agency.example.com/" }, "ip");
    // AGENCY login of this agency
    const au = await db.user.create({ data: { email: `agency_links_${Date.now()}@m15.local`, role: "AGENCY", agencyId: a.id, name: "agency links" } });
    agencyUser = { id: au.id, role: "AGENCY", agencyId: a.id } as Actor;
    // non-ADMIN cannot manage agencies (RBAC unchanged)
    expect(await code(svc.agencies.updateAgency(agencyUser, a.id, { linkUrl: "https://x.example.com/" }, "ip"))).toBe("FORBIDDEN");
  });

  it("여행 상품: agency sets its link; customer detail has the product link and the agency link; agency edit of published product → re-approval", async () => {
    const { item } = await svc.content.createContent(agencyUser, "TRAVEL_PRODUCT", { price: 90000, linkUrl: "https://tour.example.com/p/1", ko: { title: "한라산 투어" } }, "ip");
    expect(item.linkUrl).toBe("https://tour.example.com/p/1");
    await svc.content.transitionContent(admin, "TRAVEL_PRODUCT", item.id, "approve", undefined, "ip");
    const pub = (await svc.pub.getPublicContent("TRAVEL_PRODUCT", item.id, "ko")) as { linkUrl: string | null; agency: { name: string; linkUrl: string | null } | null };
    expect(pub.linkUrl).toBe("https://tour.example.com/p/1");
    expect(pub.agency).toEqual({ name: "링크 여행사", linkUrl: "http://agency.example.com/" });
    // list card carries it too
    const list = await svc.pub.listPublicContent("TRAVEL_PRODUCT", new URLSearchParams({ lang: "ko", take: "50" }));
    expect((list.items as { id: string; linkUrl: string | null }[]).find((x) => x.id === item.id)?.linkUrl).toBe("https://tour.example.com/p/1");

    expect(await code(svc.content.updateContent(agencyUser, "TRAVEL_PRODUCT", item.id, { linkUrl: "data:text/html,x" }, "ip"))).toBe("ZOD");
    // unchanged value → no edit, stays approved
    const same = await svc.content.updateContent(agencyUser, "TRAVEL_PRODUCT", item.id, { linkUrl: "https://tour.example.com/p/1" }, "ip");
    expect(same.item.status).toBe("approved");
    const r = await svc.content.updateContent(agencyUser, "TRAVEL_PRODUCT", item.id, { linkUrl: "https://tour.example.com/p/2" }, "ip");
    expect(r.item).toMatchObject({ status: "pending", linkUrl: "https://tour.example.com/p/2" });
    const audit = await lastAudit(item.id);
    expect(audit?.action).toBe("content.edit.reapproval");
    expect(audit?.before).toMatchObject({ linkUrl: "https://tour.example.com/p/1" });
    expect(audit?.after).toMatchObject({ linkUrl: "https://tour.example.com/p/2" });
    expect(await code(svc.pub.getPublicContent("TRAVEL_PRODUCT", item.id, "ko"))).toBe("NOT_FOUND");
  });

  it("관광지: shared content path — ADMIN edit keeps it published, link can be cleared", async () => {
    const { item } = await svc.content.createContent(admin, "TOUR", { agencyId, linkUrl: "https://spot.example.com", ko: { title: "성산일출봉" } }, "ip");
    await addPhoto("TOUR", item.id);
    await svc.content.transitionContent(admin, "TOUR", item.id, "approve", undefined, "ip");
    const r = await svc.content.updateContent(admin, "TOUR", item.id, { linkUrl: "https://spot.example.com/new" }, "ip");
    expect(r.item).toMatchObject({ status: "approved", linkUrl: "https://spot.example.com/new" });
    expect((await lastAudit(item.id))?.action).toBe("content.edit");
    const pub = (await svc.pub.getPublicContent("TOUR", item.id, "ko")) as { linkUrl: string | null; agency: { linkUrl: string | null } | null };
    expect(pub.linkUrl).toBe("https://spot.example.com/new");
    expect(pub.agency?.linkUrl).toBe("http://agency.example.com/");
    const cleared = await svc.content.updateContent(admin, "TOUR", item.id, { linkUrl: "  " }, "ip");
    expect(cleared.item.linkUrl).toBeNull();
    expect(((await svc.pub.getPublicContent("TOUR", item.id, "ko")) as { linkUrl: string | null }).linkUrl).toBeNull();
  });

  it("쇼핑 상품: seller sets the link of its own item; edit after approval → re-approval", async () => {
    expect(await code(svc.content.createContent(seller1, "SHOP_ITEM", { cat: "living", cond: "NEW", price: 10000, linkUrl: "ftp://shop.example.com/", ko: { title: "컵" } }, "ip"))).toBe("ZOD");
    const { item } = await svc.content.createContent(seller1, "SHOP_ITEM", { cat: "living", cond: "NEW", price: 10000, linkUrl: "https://shop.example.com/cup", ko: { title: "컵" } }, "ip");
    await addPhoto("SHOP_ITEM", item.id);
    await svc.content.transitionContent(admin, "SHOP_ITEM", item.id, "approve", undefined, "ip");
    expect(((await svc.pub.getPublicContent("SHOP_ITEM", item.id, "ko")) as { linkUrl: string | null }).linkUrl).toBe("https://shop.example.com/cup");
    expect((await svc.content.getContent(seller1, "SHOP_ITEM", item.id)).linkUrl).toBe("https://shop.example.com/cup");
    const r = await svc.content.updateContent(seller1, "SHOP_ITEM", item.id, { linkUrl: null }, "ip");
    expect(r.item).toMatchObject({ status: "pending", linkUrl: null });
  });

  it("제휴 상점: ADVERTISER edits its own partner link → re-approval; customers get it on detail and list card", async () => {
    const { item } = await svc.content.createContent(admin, "PARTNER", { name: "링크 식당", linkUrl: "https://food.example.com/", ko: { title: "링크 식당", extra: { benefit: "10% 할인" } } }, "ip");
    await addPhoto("PARTNER", item.id);
    await svc.content.transitionContent(admin, "PARTNER", item.id, "approve", undefined, "ip");
    const card = (await svc.pub.listPublicContent("PARTNER", new URLSearchParams({ lang: "ko", take: "50" }))).items as { id: string; linkUrl: string | null }[];
    expect(card.find((x) => x.id === item.id)?.linkUrl).toBe("https://food.example.com/");
    const au = await db.user.create({ data: { email: `adv_links_${Date.now()}@m15.local`, role: "ADVERTISER", partnerId: item.id, name: "adv links" } });
    advertiser = { id: au.id, role: "ADVERTISER", partnerId: item.id } as Actor;
    const r = await svc.content.updateContent(advertiser, "PARTNER", item.id, { linkUrl: "https://food.example.com/menu" }, "ip");
    expect(r.item).toMatchObject({ status: "pending", linkUrl: "https://food.example.com/menu" });
    expect((await lastAudit(item.id))?.action).toBe("content.edit.reapproval");
    await svc.content.transitionContent(admin, "PARTNER", item.id, "approve", undefined, "ip");
    expect(((await svc.pub.getPublicContent("PARTNER", item.id, "ko")) as { linkUrl: string | null }).linkUrl).toBe("https://food.example.com/menu");
  });

  it("부동산 물건: ADMIN / BROKER edit the link; broker change of a published listing → re-approval; public detail + card", async () => {
    expect(await code(svc.listings.updateListing(broker1, "seed_r1", { linkUrl: "javascript:alert(1)" }, "ip"))).toBe("ZOD");
    const a = await svc.listings.updateListing(admin, "seed_r1", { linkUrl: "https://office.example.com/r1" }, "ip");
    expect(a).toMatchObject({ status: "approved", linkUrl: "https://office.example.com/r1" });
    expect((await lastAudit("seed_r1"))?.action).toBe("listing.edit");
    expect((await svc.listings.getPublicListing("seed_r1", "ko")).linkUrl).toBe("https://office.example.com/r1");
    const cards = await svc.listings.listPublicListings({ sec: "rent", lang: "ko", take: 50 });
    expect(cards.items.find((x) => x?.id === "seed_r1")?.linkUrl).toBe("https://office.example.com/r1");
    // unchanged → nothing saved, still public
    expect((await svc.listings.updateListing(broker1, "seed_r1", { linkUrl: "https://office.example.com/r1" }, "ip")).status).toBe("approved");
    // broker change → pending (same rule as legal / terms)
    const b = await svc.listings.updateListing(broker1, "seed_r1", { linkUrl: "https://office.example.com/r1-new" }, "ip");
    expect(b).toMatchObject({ status: "pending", linkUrl: "https://office.example.com/r1-new" });
    const audit = await lastAudit("seed_r1");
    expect(audit?.action).toBe("listing.edit.reapproval");
    expect(audit?.before).toMatchObject({ linkUrl: "https://office.example.com/r1" });
    // create with a link; interpreters cannot set it
    const created = await svc.listings.createListing(broker1, { sec: "rent", linkUrl: "https://office.example.com/new" }, "ip");
    expect(created.linkUrl).toBe("https://office.example.com/new");
    const interp = await db.user.findUniqueOrThrow({ where: { email: "interp1@m15.local" } });
    expect(await code(svc.listings.updateListing({ id: interp.id, role: "INTERPRETER" } as Actor, created.id, { linkUrl: null }, "ip"))).toBe("FORBIDDEN");
  });
});
