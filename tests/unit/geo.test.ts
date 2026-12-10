/**
 * Map coordinates (owner decision 2026-12-10): parsing pasted staff input, Jeju range check, ~500 m snapping, public
 * listing serializer never leaking the exact point, field permissions / no re-approval, map app URL builders.
 */
import { describe, expect, it } from "vitest";
import {
  APPROX_RADIUS_M, COORD_PARSE_ERROR, COORD_RANGE_ERROR, amapUrl, approxPoint, baiduUrl, decimalStringToE6, decimalToE6, formatE6, formatPoint, kakaoUrl, mapAppUrl,
  mapLabel, naverUrl, parseCoordinates, parseLocationInput, pointOf, snapE6, toLatLng,
} from "@/lib/geo";
import { Prisma } from "@/server/db";
import { listingPatchSchema, zLocation } from "@/server/listings/validate";
import { forbiddenListingFields, editableGroups } from "@/server/rbac/fields";
import { statusAfterEdit } from "@/server/listings/status";
import { patchSchema, createSchema } from "@/server/content/schemas";
import { publicApproxLocation, staffLocationOf, toPublicListing, toPublicListingCard, toStaffListing } from "@/server/listings/serialize";
import { koreanAddressOf, locationOf, toPublicContent, toStaffContent } from "@/server/content/serialize";

const P = (s: string) => {
  const r = parseCoordinates(s);
  if (!r.ok) throw new Error(r.error);
  return r.value;
};

describe("parseCoordinates", () => {
  it("plain pair (Google Maps right-click copy) and variants", () => {
    expect(P("33.489011, 126.498302")).toEqual({ latE6: 33_489_011, lngE6: 126_498_302 });
    expect(P("  33.489011,126.498302 ")).toEqual({ latE6: 33_489_011, lngE6: 126_498_302 });
    expect(P("33.489011 126.498302")).toEqual({ latE6: 33_489_011, lngE6: 126_498_302 });
    expect(P("(33.489011, 126.498302)")).toEqual({ latE6: 33_489_011, lngE6: 126_498_302 });
    expect(P("33.4890, 126.4983")).toEqual({ latE6: 33_489_000, lngE6: 126_498_300 });
    expect(P("33, 126.5")).toEqual({ latE6: 33_000_000, lngE6: 126_500_000 });
  });

  it("longitude-first order is recognised (Jeju lat / lng ranges do not overlap)", () => {
    expect(P("126.498302, 33.489011")).toEqual({ latE6: 33_489_011, lngE6: 126_498_302 });
  });

  it("rounds to 6 decimals without floating-point drift", () => {
    expect(P("33.4890115, 126.4983024")).toEqual({ latE6: 33_489_012, lngE6: 126_498_302 });
    expect(P("33.48901149999, 126.1")).toEqual({ latE6: 33_489_011, lngE6: 126_100_000 });
    expect(decimalStringToE6("33.000001")).toBe(33_000_001);
    expect(decimalStringToE6("abc")).toBeNull();
  });

  it("pasted text and map URLs", () => {
    expect(P("위치: 33.489011, 126.498302 (드림타워 근처)")).toEqual({ latE6: 33_489_011, lngE6: 126_498_302 });
    // Kakao map link (name with digits before the point)
    expect(P("https://map.kakao.com/link/map/제주2호점,33.450701,126.570667")).toEqual({ latE6: 33_450_701, lngE6: 126_570_667 });
    expect(P("https://map.kakao.com/link/map/%EC%A0%9C%EC%A3%BC,33.450701,126.570667")).toEqual({ latE6: 33_450_701, lngE6: 126_570_667 });
    // Naver: c=<lng>,<lat>,zoom,…
    expect(P("https://map.naver.com/p?c=126.498302,33.489011,15,0,0,0,dh")).toEqual({ latE6: 33_489_011, lngE6: 126_498_302 });
    // query params lat / lng
    expect(P("https://m.map.naver.com/map.naver?lat=33.489011&lng=126.498302&dlevel=11")).toEqual({ latE6: 33_489_011, lngE6: 126_498_302 });
    expect(P("https://example.com/?lng=126.498302&lat=33.489011")).toEqual({ latE6: 33_489_011, lngE6: 126_498_302 });
  });

  it("degrees-minutes-seconds", () => {
    const p = P(`33°29'20.4"N 126°29'53.9"E`)!;
    expect(p.latE6).toBe(33_489_000);
    expect(p.lngE6).toBe(126_498_306);
    expect(P(`126°29'53.9"E 33°29'20.4"N`)).toEqual(p);
  });

  it("empty = no location", () => {
    expect(parseCoordinates("")).toEqual({ ok: true, value: null });
    expect(parseCoordinates("   ")).toEqual({ ok: true, value: null });
    expect(parseCoordinates(null)).toEqual({ ok: true, value: null });
  });

  it("out of the Jeju box → range error (Korean)", () => {
    expect(parseCoordinates("37.566535, 126.977969")).toEqual({ ok: false, error: COORD_RANGE_ERROR }); // Seoul
    expect(parseCoordinates("33.5, 127.5")).toEqual({ ok: false, error: COORD_RANGE_ERROR });
    expect(parseCoordinates("32.99, 126.5")).toEqual({ ok: false, error: COORD_RANGE_ERROR });
    expect(parseCoordinates(`37°33'59.5"N 126°58'40.7"E`)).toEqual({ ok: false, error: COORD_RANGE_ERROR });
    expect(COORD_RANGE_ERROR).toMatch(/제주/);
  });

  it("bounds are inclusive", () => {
    expect(P("33.0, 126.0")).toEqual({ latE6: 33_000_000, lngE6: 126_000_000 });
    expect(P("34.0, 127.0")).toEqual({ latE6: 34_000_000, lngE6: 127_000_000 });
  });

  it("unreadable text → parse error", () => {
    for (const s of ["제주시 노형동", "33.489011", "https://map.kakao.com/?urlX=791234&urlY=1123456", "064-000-2222"]) expect(parseCoordinates(s)).toEqual({ ok: false, error: COORD_PARSE_ERROR });
  });
});

describe("parseLocationInput / zLocation (API body)", () => {
  it("object, string, null", () => {
    expect(parseLocationInput({ lat: 33.489011, lng: 126.498302 })).toEqual({ ok: true, value: { latE6: 33_489_011, lngE6: 126_498_302 } });
    expect(parseLocationInput({ lat: "33.489011", lng: "126.498302" })).toEqual({ ok: true, value: { latE6: 33_489_011, lngE6: 126_498_302 } });
    expect(parseLocationInput("33.489011, 126.498302")).toEqual({ ok: true, value: { latE6: 33_489_011, lngE6: 126_498_302 } });
    expect(parseLocationInput(null)).toEqual({ ok: true, value: null });
    expect(parseLocationInput("")).toEqual({ ok: true, value: null });
  });
  it("rejects bad shapes and out-of-range objects (no lng/lat swap for objects)", () => {
    expect(parseLocationInput({ lat: 126.498302, lng: 33.489011 })).toEqual({ ok: false, error: COORD_RANGE_ERROR });
    expect(parseLocationInput({ lat: 33.4, lng: 126.4, x: 1 })).toEqual({ ok: false, error: COORD_PARSE_ERROR });
    expect(parseLocationInput({ lat: "a", lng: 126.4 })).toEqual({ ok: false, error: COORD_PARSE_ERROR });
    expect(parseLocationInput([33.4, 126.4])).toEqual({ ok: false, error: COORD_PARSE_ERROR });
    expect(parseLocationInput(33.4)).toEqual({ ok: false, error: COORD_PARSE_ERROR });
  });
  it("zLocation → DECIMAL(9,6) strings; Korean issue message", () => {
    expect(zLocation.parse({ lat: 33.48, lng: 126.5 })).toEqual({ lat: "33.480000", lng: "126.500000" });
    expect(zLocation.parse(null)).toBeNull();
    const r = zLocation.safeParse("37.5, 127.0");
    expect(r.success).toBe(false);
    expect(r.error!.issues[0]!.message).toBe(COORD_RANGE_ERROR);
    expect(listingPatchSchema.parse({ location: "33.489011, 126.498302" })).toEqual({ location: { lat: "33.489011", lng: "126.498302" } });
    expect(listingPatchSchema.parse({}).location).toBeUndefined();
  });
});

describe("format / decimal helpers", () => {
  it("formatE6 / decimalToE6 / pointOf", () => {
    expect(formatE6(33_480_000)).toBe("33.480000");
    expect(formatE6(126_000_001)).toBe("126.000001");
    expect(decimalToE6(new Prisma.Decimal("33.480000"))).toBe(33_480_000);
    expect(decimalToE6(new Prisma.Decimal("33.48"))).toBe(33_480_000);
    expect(decimalToE6(null)).toBeNull();
    expect(pointOf({ lat: new Prisma.Decimal("33.489011"), lng: new Prisma.Decimal("126.498302") })).toEqual({ latE6: 33_489_011, lngE6: 126_498_302 });
    expect(pointOf({ lat: new Prisma.Decimal("33.489011"), lng: null })).toBeNull();
    expect(formatPoint({ latE6: 33_489_011, lngE6: 126_498_302 })).toBe("33.489011, 126.498302");
    expect(formatPoint({ lat: 33.48, lng: 126.5 })).toBe("33.480000, 126.500000");
    expect(formatPoint(null)).toBe("");
    expect(toLatLng({ latE6: 33_480_000, lngE6: 126_500_100 })).toEqual({ lat: 33.48, lng: 126.5001 });
  });
});

describe("~500 m snapping", () => {
  it("rounds to the nearest 0.005°", () => {
    expect(snapE6(33_489_011)).toBe(33_490_000);
    expect(snapE6(33_487_499)).toBe(33_485_000);
    expect(snapE6(33_487_500)).toBe(33_490_000);
    expect(snapE6(126_498_302)).toBe(126_500_000);
    expect(snapE6(126_492_400)).toBe(126_490_000);
    expect(approxPoint({ latE6: 33_489_011, lngE6: 126_498_302 })).toEqual({ lat: 33.49, lng: 126.5, radiusM: APPROX_RADIUS_M });
  });
  it("the snapped point is never more than half a grid step away (≈ 280 m north–south, 235 m east–west)", () => {
    for (let lat = 33_480_000; lat < 33_490_000; lat += 137) {
      const s = snapE6(lat);
      expect(Math.abs(s - lat)).toBeLessThanOrEqual(2_500);
      expect(s % 5_000).toBe(0);
    }
  });
});

describe("map app links", () => {
  const p = { lat: 33.489011, lng: 126.498302 };
  it("Amap marker: lng,lat order, wgs84, encoded Chinese name", () => {
    const u = amapUrl(p, "黑猪肉 餐厅&店");
    expect(u).toBe("https://uri.amap.com/marker?position=126.498302,33.489011&name=%E9%BB%91%E7%8C%AA%E8%82%89%20%E9%A4%90%E5%8E%85%26%E5%BA%97&coordinate=wgs84&callnative=1");
    expect(new URL(u).searchParams.get("name")).toBe("黑猪肉 餐厅&店");
  });
  it("Baidu marker: lat,lng order, wgs84, title + content, src", () => {
    const u = new URL(baiduUrl(p, "城山日出峰"));
    expect(u.origin + u.pathname).toBe("https://api.map.baidu.com/marker");
    expect(u.searchParams.get("location")).toBe("33.489011,126.498302");
    expect(u.searchParams.get("title")).toBe("城山日出峰");
    expect(u.searchParams.get("content")).toBe("城山日出峰");
    expect(u.searchParams.get("coord_type")).toBe("wgs84");
    expect(u.searchParams.get("output")).toBe("html");
    expect(u.searchParams.get("src")).toMatch(/^webapp\./);
  });
  it("Naver: c=<lng>,<lat>,zoom", () => {
    expect(naverUrl(p)).toBe("https://map.naver.com/p?c=126.498302,33.489011,17,0,0,0,dh");
    expect(naverUrl({ lat: 33.49, lng: 126.5 }, true)).toBe("https://map.naver.com/p?c=126.500000,33.490000,15,0,0,0,dh");
  });
  it("Kakao (staff check): name,lat,lng; commas in the name cannot split the path", () => {
    expect(kakaoUrl(p, "제주, 노형")).toBe(`https://map.kakao.com/link/map/${encodeURIComponent("제주  노형")},33.489011,126.498302`);
  });
  it("all https, no Google, labels trimmed / defaulted", () => {
    for (const app of ["amap", "baidu", "naver"] as const) {
      const u = mapAppUrl(app, p, "x");
      expect(u.startsWith("https://")).toBe(true);
      expect(u).not.toMatch(/google/i);
    }
    expect(mapLabel("  a \n b  ")).toBe("a b");
    expect(mapLabel("")).toBe("位置");
    expect(mapLabel("长".repeat(60))).toHaveLength(40);
  });
});

// ── listings: permissions, status, serializers ──
const now = new Date("2026-12-10T00:00:00Z");
function listing(lat: string | null, lng: string | null) {
  return {
    id: "L1", listingNo: "R-00001", sec: "rent", ptype: null, area: "nohyeong", officeId: "o1", status: "approved",
    addr: "제주시 노형동 (예시)", areaM2: null, objType: "MULTI_HOUSEHOLD", dealType: "MONTHLY", deposit: BigInt(1_000_000), rent: BigInt(850_000), sale: null,
    mgmtFee: null, mgmtItems: null, floorsTotal: null, floor: null, approvalDate: null, direction: null, rooms: 1, baths: 1,
    moveIn: null, parking: null, minMonths: 1, maxPeople: 2, extraOk: null, extraFee: null, penalty: null, est: null, linkUrl: null,
    lat: lat === null ? null : new Prisma.Decimal(lat), lng: lng === null ? null : new Prisma.Decimal(lng),
    createdBy: "b", updatedBy: null, submittedAt: null, approvedBy: null, approvedAt: now, rejectReason: null, hiddenAt: null, createdAt: now, updatedAt: now,
    importedFromId: null, importedAt: null, importReview: "NONE", legalImportedAt: null, legalConfirmedAt: null, firstApprovedAt: now,
    office: { id: "o1", name: "드림 공인중개사사무소", addr: "제주시 노형동 1", tel: "064-000-0000", regNo: "50110-2026-00000", brokerName: "김예시", active: true, createdAt: now, updatedAt: now, i18n: [] },
    i18n: [
      { id: "i_ko", listingId: "L1", lang: "ko", title: "노형동 원룸", desc: "", tags: [], fields: {}, source: "original", reviewStatus: "draft", reviewedBy: null, reviewedAt: null, sourceChangedAt: null, updatedBy: null, createdAt: now, updatedAt: now },
      { id: "i_zh", listingId: "L1", lang: "zh_CN", title: "老衡洞单间", desc: "", tags: [], fields: { addr: "济州市 老衡洞（示例）" }, source: "human", reviewStatus: "published", reviewedBy: null, reviewedAt: now, sourceChangedAt: null, updatedBy: null, createdAt: now, updatedAt: now },
    ],
    media: [],
    property: null,
  } as never;
}

describe("listing location permissions and status", () => {
  it("ADMIN / BROKER may edit location; INTERPRETER may not", () => {
    expect(forbiddenListingFields("BROKER", { location: "33.4, 126.4" })).toEqual([]);
    expect(forbiddenListingFields("ADMIN", { location: null })).toEqual([]);
    expect(forbiddenListingFields("INTERPRETER", { location: "33.4, 126.4" })).toEqual(["location"]);
    expect(editableGroups("BROKER")).toContain("location");
    expect(editableGroups("INTERPRETER")).not.toContain("location");
  });
  it("changing the location of an approved / hidden listing does not send it back to pending", () => {
    expect(statusAfterEdit("BROKER", "approved", ["location"])).toBe("approved");
    expect(statusAfterEdit("BROKER", "hidden", ["location"])).toBe("hidden");
    expect(statusAfterEdit("BROKER", "approved", ["location", "legal"])).toBe("pending");
  });
});

describe("listing serializers: exact point staff-only, public snapped", () => {
  const EXACT = ["33.483217", "126.487693"] as const;
  it("staff view carries the exact point", () => {
    const s = toStaffListing(listing(...EXACT), "INTERPRETER");
    expect(s.location).toEqual({ lat: 33.483217, lng: 126.487693 });
    expect(staffLocationOf(listing(null, null))).toBeNull();
  });
  it("public view carries only the snapped point; the exact digits appear nowhere in the JSON", () => {
    const pub = toPublicListing(listing(...EXACT), "zh-CN")!;
    expect(pub.approxLocation).toEqual({ lat: 33.485, lng: 126.49, radiusM: 500 });
    const json = JSON.stringify(pub);
    expect(json).not.toContain("33.483217");
    expect(json).not.toContain("126.487693");
    expect(json).not.toMatch(/4832|8769/);
    expect(Object.keys(pub)).not.toContain("location");
    expect(Object.keys(pub)).not.toContain("lat");
    const card = JSON.stringify(toPublicListingCard(listing(...EXACT), "ko"));
    expect(card).not.toContain("33.483217");
    expect(card).not.toContain("126.487693");
  });
  it("no point → approxLocation null", () => {
    expect(toPublicListing(listing(null, null), "zh-CN")!.approxLocation).toBeNull();
    expect(publicApproxLocation(listing(null, null))).toBeNull();
  });
});

// ── content (tours / partners) ──
describe("content location", () => {
  it("TOUR / PARTNER schemas accept location; other types do not", () => {
    expect(patchSchema("TOUR").parse({ location: "33.461, 126.940" })).toEqual({ location: { lat: "33.461000", lng: "126.940000" } });
    expect(createSchema("PARTNER").parse({ name: "x", location: { lat: 33.48, lng: 126.48 } }).location).toEqual({ lat: "33.480000", lng: "126.480000" });
    expect(patchSchema("PARTNER").parse({ location: null })).toEqual({ location: null });
    expect(patchSchema("TOUR").safeParse({ location: "37.5, 127.0" }).success).toBe(false);
    expect(patchSchema("SHOP_ITEM").safeParse({ location: "33.4, 126.4" }).success).toBe(false);
    expect(patchSchema("TRAVEL_PRODUCT").safeParse({ location: "33.4, 126.4" }).success).toBe(false);
  });

  const row = (lat: string | null) => ({
    id: "T1", status: "approved", sort: 0, createdBy: "a", updatedBy: null, submittedAt: null, approvedBy: null, approvedAt: now, rejectReason: null, hiddenAt: null, createdAt: now, updatedAt: now,
    agencyId: null, area: "east", mapUrl: "https://map.naver.com/p/entry/place/1", staffName: "", wechatId: "", linkUrl: null,
    lat: lat === null ? null : new Prisma.Decimal(lat), lng: lat === null ? null : new Prisma.Decimal("126.940000"),
  });
  const i18n = (address?: string) => [
    { id: "c1", ownerType: "TOUR", ownerId: "T1", lang: "ko", title: "성산일출봉", desc: "", tags: [], extra: address ? { address } : {}, source: "original", reviewStatus: "draft", reviewedBy: null, reviewedAt: null, sourceChangedAt: null, machineSuggestion: null, updatedBy: null, createdAt: now, updatedAt: now },
    { id: "c2", ownerType: "TOUR", ownerId: "T1", lang: "zh_CN", title: "城山日出峰", desc: "", tags: [], extra: address ? { address: "西归浦市 城山邑" } : {}, source: "human", reviewStatus: "published", reviewedBy: null, reviewedAt: now, sourceChangedAt: null, machineSuggestion: null, updatedBy: null, createdAt: now, updatedAt: now },
  ];
  it("public tour: exact point + Korean address; staff view the same point", () => {
    const c = { type: "TOUR" as const, row: row("33.461234"), i18n: i18n("서귀포시 성산읍 성산리 1"), media: [] } as never;
    const pub = toPublicContent(c, "zh-CN") as unknown as { location: unknown; addressKo: string | null; mapUrl: string | null; extra: Record<string, string> };
    expect(pub.location).toEqual({ lat: 33.461234, lng: 126.94 });
    expect(pub.addressKo).toBe("서귀포시 성산읍 성산리 1");
    expect(pub.extra.address).toBe("西归浦市 城山邑");
    expect(pub.mapUrl).toBe("https://map.naver.com/p/entry/place/1");
    expect((toStaffContent(c, "ADMIN") as unknown as { location: unknown }).location).toEqual({ lat: 33.461234, lng: 126.94 });
  });
  it("no point / no Korean address → null", () => {
    const c = { type: "TOUR" as const, row: row(null), i18n: i18n(), media: [] } as never;
    const pub = toPublicContent(c, "zh-CN") as unknown as { location: unknown; addressKo: unknown };
    expect(pub.location).toBeNull();
    expect(pub.addressKo).toBeNull();
    expect(koreanAddressOf(c)).toBeNull();
    expect(locationOf({ lat: null, lng: null })).toBeNull();
  });
});
