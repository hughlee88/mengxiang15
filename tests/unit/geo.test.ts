/**
 * Map coordinates (owner decisions 2026-12-10 / 2026-12-12): parsing pasted staff input, Jeju range check, exact public
 * listing point + addresses, field permissions / no re-approval, map app URL builders (point and Korean address search),
 * the customer location block rules (which links / copy buttons appear).
 */
import { describe, expect, it } from "vitest";
import {
  COORD_PARSE_ERROR, COORD_RANGE_ERROR, amapUrl, baiduUrl, cnMapUrl, decimalStringToE6, decimalToE6, formatE6, formatPoint, kakaoSearchUrl, kakaoUrl, koMapUrl,
  mapLabel, naverSearchUrl, naverUrl, parseCoordinates, parseLocationInput, placeLinks, pointOf, toLatLng,
} from "@/lib/geo";
import { Prisma } from "@/server/db";
import { listingPatchSchema, zLocation } from "@/server/listings/validate";
import { forbiddenListingFields, editableGroups } from "@/server/rbac/fields";
import { statusAfterEdit } from "@/server/listings/status";
import { patchSchema, createSchema } from "@/server/content/schemas";
import { listingAddresses, listingLocationOf, toPublicListing, toPublicListingCard, toStaffListing } from "@/server/listings/serialize";
import { chineseAddressOf, koreanAddressOf, locationOf, toPublicContent, toStaffContent } from "@/server/content/serialize";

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
  it("Naver: c=<lng>,<lat>,17", () => {
    expect(naverUrl(p)).toBe("https://map.naver.com/p?c=126.498302,33.489011,17,0,0,0,dh");
    expect(naverUrl({ lat: 33.49, lng: 126.5 })).toBe("https://map.naver.com/p?c=126.500000,33.490000,17,0,0,0,dh");
  });
  it("Kakao pin: name,lat,lng; commas in the name cannot split the path", () => {
    expect(kakaoUrl(p, "제주, 노형")).toBe(`https://map.kakao.com/link/map/${encodeURIComponent("제주  노형")},33.489011,126.498302`);
  });
  it("all https, no Google, labels trimmed / defaulted", () => {
    for (const u of [cnMapUrl("amap", p, "x"), cnMapUrl("baidu", p, "x"), koMapUrl("naver", p, "x", null)!, koMapUrl("kakao", p, "x", null)!, naverSearchUrl("제주시")!, kakaoSearchUrl("제주시")!]) {
      expect(u.startsWith("https://")).toBe(true);
      expect(u).not.toMatch(/google/i);
    }
    expect(mapLabel("  a \n b  ")).toBe("a b");
    expect(mapLabel("")).toBe("位置");
    expect(mapLabel("长".repeat(60))).toHaveLength(40);
  });
});

describe("Korean map apps without a point: address search links (Korean encoding)", () => {
  const addr = "제주특별자치도 제주시 노형로 123";
  it("Kakao /link/search/<encoded address>, Naver /p/search/<encoded address>", () => {
    expect(kakaoSearchUrl(addr)).toBe("https://map.kakao.com/link/search/%EC%A0%9C%EC%A3%BC%ED%8A%B9%EB%B3%84%EC%9E%90%EC%B9%98%EB%8F%84%20%EC%A0%9C%EC%A3%BC%EC%8B%9C%20%EB%85%B8%ED%98%95%EB%A1%9C%20123");
    expect(naverSearchUrl(addr)).toBe(`https://map.naver.com/p/search/${encodeURIComponent(addr)}`);
    expect(decodeURIComponent(new URL(naverSearchUrl(addr)!).pathname.split("/").pop()!)).toBe(addr);
  });
  it("slashes, ampersands, # and ? are encoded (cannot break the path); whitespace collapsed; empty → null", () => {
    const u = kakaoSearchUrl("  제주시 1/2 & #3 ?x \n 노형동 ")!;
    expect(u).toBe(`https://map.kakao.com/link/search/${encodeURIComponent("제주시 1/2 & #3 ?x 노형동")}`);
    expect(new URL(u).pathname.split("/")).toHaveLength(4);
    expect(new URL(u).search).toBe("");
    expect(new URL(u).hash).toBe("");
    expect(kakaoSearchUrl("   ")).toBeNull();
    expect(naverSearchUrl(null)).toBeNull();
  });
  it("koMapUrl: point wins, else address search, else null", () => {
    const p = { lat: 33.489011, lng: 126.498302 };
    expect(koMapUrl("kakao", p, "노형 원룸", addr)).toBe(kakaoUrl(p, "노형 원룸"));
    expect(koMapUrl("naver", p, "x", addr)).toBe(naverUrl(p));
    expect(koMapUrl("kakao", null, "x", addr)).toBe(kakaoSearchUrl(addr));
    expect(koMapUrl("naver", null, "x", addr)).toBe(naverSearchUrl(addr));
    expect(koMapUrl("naver", null, "x", "")).toBeNull();
  });
});

describe("customer location block rules (placeLinks)", () => {
  const p = { lat: 33.489011, lng: 126.498302 };
  const ko = "제주시 노형동 1";
  const zh = "济州市 老衡洞 1";
  it("with a point: 高德 / 百度 markers + Naver / Kakao pins, no paste hint, both copy buttons", () => {
    const x = placeLinks({ point: p, name: "老衡洞单间", addressKo: ko, addressZh: zh });
    expect(x.cn.map((l) => l.app)).toEqual(["amap", "baidu"]);
    expect(x.cn[0]!.url).toBe(amapUrl(p, "老衡洞单间"));
    expect(x.ko.map((l) => l.app)).toEqual(["naver", "kakao"]);
    expect(x.ko[1]!.url).toBe(kakaoUrl(p, "老衡洞单间"));
    expect(x.cnHint).toBe(false);
    expect(x).toMatchObject({ copyZh: zh, copyKo: ko });
  });
  it("without a point: no Chinese buttons, a paste hint, Korean apps search the Korean address", () => {
    const x = placeLinks({ point: null, name: "x", addressKo: ko, addressZh: zh });
    expect(x.cn).toEqual([]);
    expect(x.cnHint).toBe(true);
    expect(x.ko.map((l) => l.url)).toEqual([naverSearchUrl(ko), kakaoSearchUrl(ko)]);
  });
  it("copy rules: 中文 only when a published translation exists and differs from the Korean text; 韩文 = Korean original", () => {
    expect(placeLinks({ point: null, name: "x", addressKo: ko, addressZh: null })).toMatchObject({ copyZh: null, copyKo: ko, cnHint: true });
    expect(placeLinks({ point: null, name: "x", addressKo: ko, addressZh: "  " }).copyZh).toBeNull();
    expect(placeLinks({ point: null, name: "x", addressKo: "Jeju 1", addressZh: "Jeju 1" }).copyZh).toBeNull();
    expect(placeLinks({ point: null, name: "x", addressKo: ` ${ko} ` }).copyKo).toBe(ko);
  });
  it("nothing at all → nothing (no hint without an address)", () => {
    expect(placeLinks({ point: null, name: "x" })).toEqual({ cn: [], ko: [], cnHint: false, copyZh: null, copyKo: null });
    // a point without any address: all four apps, no copy buttons
    const x = placeLinks({ point: p, name: "x", addressKo: null });
    expect(x.cn).toHaveLength(2);
    expect(x.ko).toHaveLength(2);
    expect(x.copyKo).toBeNull();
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

describe("listing serializers: exact point for staff and customers (2026-12-12), addresses for the map block", () => {
  const EXACT = ["33.483217", "126.487693"] as const;
  it("staff view carries the exact point and how it was set", () => {
    const s = toStaffListing(listing(...EXACT), "INTERPRETER");
    expect(s.location).toEqual({ lat: 33.483217, lng: 126.487693 });
    expect(s.coordsStatus).toBe("manual");
    expect(listingLocationOf(listing(null, null))).toBeNull();
    expect(toStaffListing({ ...(listing(...EXACT) as object), coordsSource: "geocoded" } as never, "ADMIN").coordsStatus).toBe("geocoded");
    expect(toStaffListing(listing(null, null), "ADMIN").coordsStatus).toBe("none");
  });
  it("public view carries the exact point (no approximation any more) and both addresses", () => {
    const pub = toPublicListing(listing(...EXACT), "zh-CN")!;
    expect(pub.location).toEqual({ lat: 33.483217, lng: 126.487693 });
    expect(Object.keys(pub)).not.toContain("approxLocation");
    expect(pub.addressKo).toBe("제주시 노형동 (예시)");
    expect(pub.addressZh).toBe("济州市 老衡洞（示例）");
    // ko customers get the same block
    expect(toPublicListing(listing(...EXACT), "ko")!).toMatchObject({ addressKo: "제주시 노형동 (예시)", addressZh: "济州市 老衡洞（示例）" });
    // internal geocoding columns never reach customers
    expect(JSON.stringify(pub)).not.toMatch(/coordsSource|geocode/);
    // feed cards have no point
    expect(JSON.stringify(toPublicListingCard(listing(...EXACT), "ko"))).not.toContain("33.483217");
  });
  it("no point → location null; the address block still exists", () => {
    const pub = toPublicListing(listing(null, null), "zh-CN")!;
    expect(pub.location).toBeNull();
    expect(pub.addressKo).toBe("제주시 노형동 (예시)");
  });
  it("Chinese address: published zh-CN translation only, not when stale (Korean 소재지 changed since)", () => {
    const base = listing(null, null) as unknown as { addr: string; i18n: { lang: string; reviewStatus: string; fields: unknown; fieldSources?: unknown }[] };
    const withZh = (status: string, fieldSources: unknown, addr = base.addr) =>
      listingAddresses({ addr, i18n: [{ ...base.i18n[1]!, reviewStatus: status, fieldSources }] } as never);
    expect(withZh("published", { addr: "제주시 노형동 (예시)" }).addressZh).toBe("济州市 老衡洞（示例）");
    expect(withZh("published", undefined).addressZh).toBe("济州市 老衡洞（示例）"); // legacy row without recorded source
    expect(withZh("reviewed", undefined).addressZh).toBeNull();
    expect(withZh("draft", undefined).addressZh).toBeNull();
    expect(withZh("published", { addr: "제주시 연동 9" }).addressZh).toBeNull();
    expect(withZh("published", undefined, "Jeju 1").addressZh).toBeNull(); // no Hangul → the address itself
    expect(listingAddresses({ addr: "  ", i18n: [] } as never)).toEqual({ addressKo: null, addressZh: null });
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
  it("Chinese address: the published zh-CN address only; hidden when stale / unpublished / no Korean address", () => {
    const mk = (zh: Record<string, unknown>) => ({ type: "TOUR" as const, row: row(null), i18n: [i18n("서귀포시 성산읍 성산리 1")[0]!, { ...i18n("서귀포시 성산읍 성산리 1")[1]!, ...zh }], media: [] }) as never;
    expect(chineseAddressOf(mk({}))).toBe("西归浦市 城山邑");
    expect((toPublicContent(mk({}), "ko") as unknown as { addressZh: string | null }).addressZh).toBe("西归浦市 城山邑");
    expect(chineseAddressOf(mk({ sourceChangedAt: now }))).toBeNull();
    expect(chineseAddressOf(mk({ reviewStatus: "reviewed" }))).toBeNull();
    expect(chineseAddressOf(mk({ extra: {} }))).toBeNull();
    expect(chineseAddressOf(mk({ extra: { address: "서귀포시 성산읍 성산리 1" } }))).toBeNull(); // same text as the Korean one
  });
  it("staff view: coordsStatus manual / geocoded / notFound / none", async () => {
    const { addressHash } = await import("@/server/geo/geocode");
    const st = (r: Record<string, unknown>, addr?: string) =>
      (toStaffContent({ type: "TOUR" as const, row: { ...row(null), coordsSource: null, geocodeTriedAt: null, geocodeAddrHash: null, ...r }, i18n: i18n(addr), media: [] } as never, "ADMIN") as unknown as { coordsStatus: string }).coordsStatus;
    expect(st({ lat: new Prisma.Decimal("33.46"), lng: new Prisma.Decimal("126.94"), coordsSource: "manual" })).toBe("manual");
    expect(st({ lat: new Prisma.Decimal("33.46"), lng: new Prisma.Decimal("126.94"), coordsSource: "geocoded" })).toBe("geocoded");
    expect(st({ geocodeTriedAt: now, geocodeAddrHash: addressHash("서귀포시 1") }, "서귀포시 1")).toBe("notFound");
    expect(st({ geocodeTriedAt: now, geocodeAddrHash: addressHash("서귀포시 1") }, "서귀포시 2")).toBe("none"); // address changed since
    expect(st({})).toBe("none");
  });
});
