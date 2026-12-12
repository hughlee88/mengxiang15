/**
 * Map coordinates (owner decisions 2026-12-10 / 2026-12-12) against a real database:
 *  - listings: broker / admin round trip, no re-approval, interpreter cannot edit, public API + rendered map block carry
 *    the EXACT point and the Korean / published Chinese 소재지
 *  - tours / partners: staff round trip, exact public point + Korean / Chinese address, travel product shows its tour
 *  - automatic coordinates (Kakao, fetch MOCKED): create / address change / manual wins / clear → automatic / no key
 * Runs against a THROWAWAY database after `prisma migrate deploy` + `prisma db seed`. Skipped unless M15_TEST_DATABASE_URL:
 *   M15_TEST_DATABASE_URL=postgresql://…/m15_test_xxx npx vitest run tests/unit/geo-db.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import { ZodError } from "zod";
import { ApiError } from "@/server/errors";
import type { Actor } from "@/server/rbac/ownership";
import { COORD_RANGE_ERROR } from "@/lib/geo";

// route handlers call connection() (request-time only); outside Next there is no request scope
vi.mock("next/server", async (orig) => {
  const m = await orig<typeof import("next/server")>();
  return { ...m, connection: async () => {} };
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
    if (e instanceof ZodError) return `ZOD:${e.issues[0]?.message}`;
    throw e;
  }
}

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
async function get(h: Handler, path: string, params: Record<string, string>) {
  const res = await h(new NextRequest(`http://localhost${path}`, { headers: { "x-forwarded-for": "10.0.0.9" } }), { params: Promise.resolve(params) });
  return { status: res.status, text: await res.text() };
}

const EXACT = { lat: 33.483217, lng: 126.487693 };

d("map coordinates — DB", () => {
  let db: ReturnType<typeof import("@/server/db")["getDb"]>;
  let listings: typeof import("@/server/listings/service");
  let content: typeof import("@/server/content/service");
  let pub: typeof import("@/server/content/public");
  let admin: Actor, broker1: Actor, interp1: Actor, adv1: Actor;
  const tag = `geo${Date.now().toString(36)}`;
  let listingId = "";
  let tourId = "";
  let travelId = "";

  beforeAll(async () => {
    db = (await import("@/server/db")).getDb();
    listings = await import("@/server/listings/service");
    content = await import("@/server/content/service");
    pub = await import("@/server/content/public");
    const u = async (email: string) => {
      const x = await db.user.findUniqueOrThrow({ where: { email } });
      return { id: x.id, role: x.role, officeId: x.officeId, storeId: x.storeId, agencyId: x.agencyId, partnerId: x.partnerId } as Actor;
    };
    admin = await u("admin@m15.local");
    broker1 = await u("broker1@m15.local");
    interp1 = await u("interp1@m15.local");
    adv1 = await u("advertiser1@m15.local");

    // an approved rent listing of broker1's office with a published zh-CN text (no point yet)
    const { nextListingNo } = await import("@/server/listings/number");
    const now = new Date();
    const l = await db.listing.create({
      data: {
        id: `${tag}_l`, listingNo: await nextListingNo(db, "rent"), sec: "rent", area: "nohyeong", officeId: broker1.officeId!, status: "approved", createdBy: broker1.id,
        approvedAt: now, approvedBy: admin.id, firstApprovedAt: now, minMonths: 1, rent: BigInt(800000), deposit: BigInt(1000000), dealType: "MONTHLY", objType: "MULTI_HOUSEHOLD",
        addr: "제주시 노형동 (예시)", areaM2: "24.5",
      },
    });
    listingId = l.id;
    await db.listingI18n.create({ data: { listingId, lang: "ko", title: `${tag} 원룸`, source: "original", reviewStatus: "draft" } });
    await db.listingI18n.create({ data: { listingId, lang: "zh_CN", title: `${tag} 单间`, fields: { addr: "济州市 老衡洞（示例）" }, source: "human", reviewStatus: "published" } });
  });

  afterAll(async () => {
    if (!db) return;
    await db.contentI18n.deleteMany({ where: { ownerId: { in: [tourId, travelId].filter(Boolean) } } });
    if (travelId) {
      await db.productFeeSplitRow.deleteMany({ where: { version: { ownerId: travelId } } }).catch(() => undefined);
      await db.productFeeSplitVersion.deleteMany({ where: { ownerId: travelId } }).catch(() => undefined);
      await db.travelProduct.deleteMany({ where: { id: travelId } });
    }
    if (tourId) await db.tour.deleteMany({ where: { id: tourId } });
    await db.listingI18n.deleteMany({ where: { listingId } });
    await db.listing.deleteMany({ where: { id: listingId } });
  });

  it("listing: broker sets the point on an approved listing → stays approved, staff view exact, audited", async () => {
    const before = await db.auditLog.count({ where: { targetId: listingId } });
    const v = await listings.updateListing(broker1, listingId, { location: "33.483217, 126.487693" }, "ip");
    expect(v.status).toBe("approved");
    expect(v.location).toEqual(EXACT);
    const row = await db.listing.findUniqueOrThrow({ where: { id: listingId } });
    expect(row.lat?.toString()).toBe("33.483217");
    expect(row.lng?.toString()).toBe("126.487693");
    expect(await db.auditLog.count({ where: { targetId: listingId, action: "listing.edit" } })).toBeGreaterThan(0);
    expect(await db.auditLog.count({ where: { targetId: listingId } })).toBe(before + 1);
    // same point again (other format) → no edit
    const updatedAt = row.updatedAt.getTime();
    await listings.updateListing(broker1, listingId, { location: { lat: 33.483217, lng: 126.487693 } }, "ip");
    expect((await db.listing.findUniqueOrThrow({ where: { id: listingId } })).updatedAt.getTime()).toBe(updatedAt);
    // interpreter sees the exact point (staff view) but cannot edit it
    expect((await listings.getListing(interp1, listingId)).location).toEqual(EXACT);
  });

  it("listing: validation and permissions", async () => {
    expect(await code(listings.updateListing(broker1, listingId, { location: "37.566535, 126.977969" }, "ip"))).toBe(`ZOD:${COORD_RANGE_ERROR}`);
    expect(await code(listings.updateListing(interp1, listingId, { location: "33.49, 126.49" }, "ip"))).toBe("FORBIDDEN");
    // ADMIN may edit it too (no import review needed: not a legal item)
    const v = await listings.updateListing(admin, listingId, { location: "33.483217 126.487693" }, "ip");
    expect(v.location).toEqual(EXACT);
    expect(v.legalConfirmation.required).toBe(false);
  });

  it("listing: public API and the rendered map block carry the exact point and both addresses", async () => {
    const { GET } = await import("@/app/api/public/listings/[id]/route");
    for (const lang of ["zh-CN", "ko"]) {
      const r = await get(GET as unknown as Handler, `/api/public/listings/${listingId}?lang=${lang}`, { id: listingId });
      expect(r.status).toBe(200);
      const data = JSON.parse(r.text).data;
      expect(data.location).toEqual(EXACT);
      expect(data.approxLocation).toBeUndefined();
      expect(data.addressKo).toBe("제주시 노형동 (예시)");
      expect(data.addressZh).toBe("济州市 老衡洞（示例）");
      expect(r.text).not.toMatch(/coordsSource|geocode/);
    }
    const p = await listings.getPublicListing(listingId, "zh-CN");
    const { MapButtons } = await import("@/components/customer/MapButtons");
    const html = renderToStaticMarkup(createElement(MapButtons, { point: p.location, name: p.text.title, locale: "zh-CN", addressKo: p.addressKo, addressZh: p.addressZh }));
    expect(html).toContain("position=126.487693,33.483217");
    expect(html).toContain("location=33.483217,126.487693");
    expect(html).toContain("map.naver.com/p?c=126.487693,33.483217,17");
    expect(html).toContain("map.kakao.com/link/map/");
    expect(html).toContain("复制中文地址");
    expect(html).toContain("复制韩文地址");
    expect(html).not.toContain("大致位置");
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
    expect(html).not.toMatch(/<script|<iframe/);
  });

  it("listing: removing the point (no key → stays empty; customers get address search links + copy buttons)", async () => {
    const v = await listings.updateListing(broker1, listingId, { location: null }, "ip");
    expect(v.location).toBeNull();
    expect(v.coordsStatus).toBe("none");
    expect(v.status).toBe("approved");
    const p = await listings.getPublicListing(listingId, "zh-CN");
    expect(p.location).toBeNull();
    const { MapButtons } = await import("@/components/customer/MapButtons");
    const html = renderToStaticMarkup(createElement(MapButtons, { point: p.location, name: p.text.title, locale: "zh-CN", addressKo: p.addressKo, addressZh: p.addressZh }));
    expect(html).not.toContain("uri.amap.com");
    expect(html).not.toContain("api.map.baidu.com");
    expect(html).toContain("粘贴到高德或百度地图的搜索框查找");
    expect(html).toContain(`https://map.kakao.com/link/search/${encodeURIComponent("제주시 노형동 (예시)")}`);
    expect(html).toContain(`https://map.naver.com/p/search/${encodeURIComponent("제주시 노형동 (예시)")}`);
  });

  it("tour: staff round trip, public exact point + Korean address, travel product shows the tour place", async () => {
    const { item } = await content.createContent(admin, "TOUR", { area: "east", location: "33.458056, 126.942500", ko: { title: `${tag} 관광지`, extra: { address: "서귀포시 성산읍 (예시)" } } }, "ip");
    tourId = item.id;
    expect((item as unknown as { location: unknown }).location).toEqual({ lat: 33.458056, lng: 126.9425 });
    expect(await code(content.updateContent(admin, "TOUR", tourId, { location: "37.5, 127.0" }, "ip"))).toBe(`ZOD:${COORD_RANGE_ERROR}`);
    const again = await content.updateContent(admin, "TOUR", tourId, { location: { lat: 33.458056, lng: 126.9425 } }, "ip");
    expect((again.item as unknown as { updatedAt: string }).updatedAt).toBe((item as unknown as { updatedAt: string }).updatedAt); // unchanged → no write
    await db.tour.update({ where: { id: tourId }, data: { status: "approved", approvedAt: new Date(), approvedBy: admin.id } });
    await db.contentI18n.create({ data: { ownerType: "TOUR", ownerId: tourId, lang: "zh_CN", title: `${tag} 景点`, extra: { address: "西归浦市 城山邑（示例）" }, source: "human", reviewStatus: "published" } });

    const t = (await pub.getPublicContent("TOUR", tourId, "zh-CN")) as unknown as { location: unknown; addressKo: string | null; addressZh: string | null };
    expect(t.location).toEqual({ lat: 33.458056, lng: 126.9425 });
    expect(t.addressKo).toBe("서귀포시 성산읍 (예시)");
    expect(t.addressZh).toBe("西归浦市 城山邑（示例）");

    const tp = await content.createContent(admin, "TRAVEL_PRODUCT", { price: 50000, agencyId: (await db.agency.findFirstOrThrow()).id, tourId, ko: { title: `${tag} 상품` } }, "ip");
    travelId = tp.item.id;
    await db.travelProduct.update({ where: { id: travelId }, data: { status: "approved", approvedAt: new Date(), approvedBy: admin.id, agencyId: (await db.tour.findUniqueOrThrow({ where: { id: tourId } })).agencyId } });
    await db.contentI18n.create({ data: { ownerType: "TRAVEL_PRODUCT", ownerId: travelId, lang: "zh_CN", title: `${tag} 产品`, source: "human", reviewStatus: "published" } });
    const p = (await pub.getPublicContent("TRAVEL_PRODUCT", travelId, "zh-CN")) as unknown as { tourPlace: { title: string; location: unknown; addressKo: string | null } | null };
    expect(p.tourPlace).toEqual({ title: `${tag} 景点`, lang: "zh-CN", location: { lat: 33.458056, lng: 126.9425 }, addressKo: "서귀포시 성산읍 (예시)", addressZh: "西归浦市 城山邑（示例）" });
    // tour hidden → no place
    await db.tour.update({ where: { id: tourId }, data: { status: "hidden" } });
    expect(((await pub.getPublicContent("TRAVEL_PRODUCT", travelId, "zh-CN")) as unknown as { tourPlace: unknown; tourId: unknown }).tourPlace).toBeNull();
    await db.tour.update({ where: { id: tourId }, data: { status: "approved" } });
  });

  it("partner: seed sample point is public; the advertiser's own edit follows the content re-approval rule", async () => {
    const pid = adv1.partnerId!;
    const p0 = (await pub.getPublicContent("PARTNER", pid, "zh-CN")) as unknown as { location: unknown; addressKo: string | null };
    expect(p0.location).toEqual({ lat: 33.484, lng: 126.481 });
    expect(p0.addressKo).toBe("제주시 노형동 (예시)");
    const before = await db.partner.findUniqueOrThrow({ where: { id: pid } });
    try {
      const r = await content.updateContent(adv1, "PARTNER", pid, { location: "33.485500, 126.482500" }, "ip");
      expect((r.item as unknown as { location: unknown }).location).toEqual({ lat: 33.4855, lng: 126.4825 });
      expect(r.item.status).toBe("pending");
      // interpreters cannot write content
      expect(await code(content.updateContent(interp1, "PARTNER", pid, { location: "33.48, 126.48" }, "ip"))).toBe("FORBIDDEN");
    } finally {
      await db.partner.update({
        where: { id: pid },
        data: { lat: before.lat, lng: before.lng, coordsSource: before.coordsSource, status: before.status, approvedAt: before.approvedAt, approvedBy: before.approvedBy, submittedAt: before.submittedAt },
      });
    }
  });

  it("DB check: lat and lng are both set or both null; coords_source only manual / geocoded", async () => {
    await expect(db.$executeRawUnsafe(`UPDATE listings SET lat = 33.5 WHERE id = '${listingId}'`)).rejects.toThrow();
    await expect(db.$executeRawUnsafe(`UPDATE listings SET coords_source = 'guess' WHERE id = '${listingId}'`)).rejects.toThrow();
  });

  it("seed points are manual (never replaced by the geocoder)", async () => {
    expect((await db.partner.findUniqueOrThrow({ where: { id: adv1.partnerId! } })).coordsSource).toBe("manual");
  });

  describe("automatic coordinates (Kakao, fetch mocked)", () => {
    const calls: string[] = [];
    let answer: { y: string; x: string } | null = { y: "33.488812", x: "126.491234" };
    beforeAll(() => {
      process.env.KAKAO_REST_API_KEY = "test_rest_key_0123456789abcdef";
      vi.stubGlobal("fetch", async (url: string, init: { headers: Record<string, string> }) => {
        expect(init.headers.Authorization).toBe("KakaoAK test_rest_key_0123456789abcdef");
        calls.push(new globalThis.URL(url).searchParams.get("query") ?? "");
        return new Response(JSON.stringify({ documents: answer ? [answer] : [] }), { status: 200, headers: { "content-type": "application/json" } });
      });
    });
    afterAll(() => {
      delete process.env.KAKAO_REST_API_KEY;
      vi.unstubAllGlobals();
    });

    it("listing: broker edits 소재지 without a point → geocoded (no re-approval for the point itself)", async () => {
      calls.length = 0;
      await db.listing.update({ where: { id: listingId }, data: { lat: null, lng: null, coordsSource: null, geocodeTriedAt: null, geocodeAddrHash: null, status: "draft" } });
      const v = await listings.updateListing(broker1, listingId, { legal: { addr: "제주시 노형로 1 (노형동)" } }, "ip");
      expect(calls).toEqual(["제주시 노형로 1"]);
      expect(v.location).toEqual({ lat: 33.488812, lng: 126.491234 });
      expect(v.coordsStatus).toBe("geocoded");
      const audit = await db.auditLog.findFirstOrThrow({ where: { targetId: listingId, action: "geo.geocoded" }, orderBy: { id: "desc" } });
      expect(JSON.stringify(audit.after)).not.toContain("노형로");
      // unrelated save → no Kakao call
      await listings.updateListing(broker1, listingId, { linkUrl: "https://example.com/a" }, "ip");
      expect(calls).toHaveLength(1);
    });

    it("address change re-geocodes a geocoded point; a not-found address leaves no stale pin", async () => {
      calls.length = 0;
      answer = { y: "33.499000", x: "126.531000" };
      let v = await listings.updateListing(broker1, listingId, { legal: { addr: "제주시 연동 9" } }, "ip");
      expect(v.location).toEqual({ lat: 33.499, lng: 126.531 });
      answer = null;
      v = await listings.updateListing(broker1, listingId, { legal: { addr: "제주시 어딘가 0" } }, "ip");
      expect(v.location).toBeNull();
      expect(v.coordsStatus).toBe("notFound");
      expect(calls).toHaveLength(2);
    });

    it("out-of-Jeju result is discarded", async () => {
      answer = { y: "37.566535", x: "126.977969" };
      const v = await listings.updateListing(broker1, listingId, { legal: { addr: "서울특별시 중구 세종대로 110" } }, "ip");
      expect(v.location).toBeNull();
    });

    it("manual wins: a staff point is kept when the address changes; clearing it hands over to the automatic search", async () => {
      answer = { y: "33.488812", x: "126.491234" };
      let v = await listings.updateListing(broker1, listingId, { location: "33.483217, 126.487693" }, "ip");
      expect(v.coordsStatus).toBe("manual");
      calls.length = 0;
      v = await listings.updateListing(broker1, listingId, { legal: { addr: "제주시 노형로 2" } }, "ip");
      expect(v.location).toEqual(EXACT);
      expect(v.coordsStatus).toBe("manual");
      expect(calls).toHaveLength(0);
      v = await listings.updateListing(broker1, listingId, { location: null }, "ip");
      expect(v.location).toEqual({ lat: 33.488812, lng: 126.491234 });
      expect(v.coordsStatus).toBe("geocoded");
      expect(calls).toEqual(["제주시 노형로 2"]);
    });

    it("tour: created with a Korean address and no point → geocoded; ko address edit re-geocodes; manual kept", async () => {
      answer = { y: "33.458700", x: "126.942500" };
      calls.length = 0;
      const { item } = await content.createContent(admin, "TOUR", { area: "east", ko: { title: `${tag} 자동`, extra: { address: "서귀포시 성산읍 일출로 284-12" } } }, "ip");
      const id = item.id;
      try {
        expect((item as unknown as { location: unknown; coordsStatus: string }).location).toEqual({ lat: 33.4587, lng: 126.9425 });
        expect((item as unknown as { coordsStatus: string }).coordsStatus).toBe("geocoded");
        answer = { y: "33.450000", x: "126.930000" };
        const r = await content.putContentI18n(admin, "TOUR", id, "ko", { title: `${tag} 자동`, desc: "", tags: [], extra: { address: "서귀포시 성산읍 1" } }, "ip");
        expect((r as unknown as { location: unknown }).location).toEqual({ lat: 33.45, lng: 126.93 });
        await content.updateContent(admin, "TOUR", id, { location: "33.461000, 126.940000" }, "ip");
        answer = { y: "33.300000", x: "126.300000" };
        const r2 = await content.updateContent(admin, "TOUR", id, { ko: { extra: { address: "서귀포시 다른곳 2" } } }, "ip");
        expect((r2.item as unknown as { location: unknown; coordsStatus: string }).location).toEqual({ lat: 33.461, lng: 126.94 });
        expect((r2.item as unknown as { coordsStatus: string }).coordsStatus).toBe("manual");
        expect(calls).toEqual(["서귀포시 성산읍 일출로 284-12", "서귀포시 성산읍 1"]);
      } finally {
        await db.contentI18n.deleteMany({ where: { ownerType: "TOUR", ownerId: id } });
        await db.tour.deleteMany({ where: { id } });
      }
    });

    it("backfill: fills a partner without a point", async () => {
      const pid = adv1.partnerId!;
      const before = await db.partner.findUniqueOrThrow({ where: { id: pid } });
      answer = { y: "33.484500", x: "126.481500" };
      try {
        await db.partner.update({ where: { id: pid }, data: { lat: null, lng: null, coordsSource: null, geocodeTriedAt: null, geocodeAddrHash: null } });
        const { runGeocodeBackfill } = await import("@/server/geo/sync");
        for (let i = 0; i < 20; i++) {
          const r = await runGeocodeBackfill({ db, batch: 50, delayMs: 0 });
          if (!("examined" in r) || r.examined === 0) break;
        }
        const p = await db.partner.findUniqueOrThrow({ where: { id: pid } });
        expect(p.coordsSource).toBe("geocoded");
        expect(p.lat?.toString()).toBe("33.4845");
      } finally {
        await db.partner.update({ where: { id: pid }, data: { lat: before.lat, lng: before.lng, coordsSource: before.coordsSource, geocodeTriedAt: null, geocodeAddrHash: null } });
      }
    });
  });
});
