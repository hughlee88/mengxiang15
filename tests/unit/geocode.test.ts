/**
 * Automatic coordinates (owner decision 2026-12-12): Kakao Local API address → point, with a MOCKED fetch (no network).
 *  - geocodeKoreanAddress: success, out-of-Jeju result discarded, timeout, no key, HTTP error, no result, query cleaning
 *  - syncGeocode on an in-memory listing store: manual points are never overwritten, address change re-geocodes,
 *    failures never throw and never log the address, retry throttling
 *  - runGeocodeBackfill: skipped without key, rate-limited batch
 *  - readiness line
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { GEOCODE, addressHash, geocodeKoreanAddress, geocodeQuery, geocodingEnabled, kakaoRestKey, type FetchLike } from "@/server/geo/geocode";
import { manualLocationData, runGeocodeBackfill, syncGeocode } from "@/server/geo/sync";
import { geocodeCheck } from "@/server/ops/readiness";
import type { Db } from "@/server/db";

const ENV = { KAKAO_REST_API_KEY: "test_rest_key_0123456789abcdef" };
const ADDR = "제주특별자치도 제주시 노형로 123";

type Call = { url: string; headers: Record<string, string> };
function mockFetch(body: unknown, status = 200, calls: Call[] = []): FetchLike {
  return async (url, init) => {
    calls.push({ url, headers: init.headers });
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
}
const doc = (y: string, x: string) => ({ documents: [{ address_name: "x", y, x }], meta: { total_count: 1 } });

describe("geocodeKoreanAddress (mocked fetch)", () => {
  it("success: documents[0].y = lat, .x = lng, exact micro-degrees; Kakao request shape", async () => {
    const calls: Call[] = [];
    const r = await geocodeKoreanAddress(ADDR, { env: ENV, fetch: mockFetch(doc("33.4842105", "126.4807312"), 200, calls) });
    expect(r).toEqual({ ok: true, point: { latE6: 33_484_211, lngE6: 126_480_731 } });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://dapi.kakao.com/v2/local/search/address.json?query=${encodeURIComponent(ADDR)}`);
    expect(calls[0]!.headers.Authorization).toBe(`KakaoAK ${ENV.KAKAO_REST_API_KEY}`);
  });
  it("a result outside the Jeju box (e.g. Seoul) is discarded", async () => {
    const r = await geocodeKoreanAddress("서울특별시 중구 세종대로 110", { env: ENV, fetch: mockFetch(doc("37.566535", "126.977969")) });
    expect(r).toEqual({ ok: false, reason: "out-of-bounds" });
  });
  it("timeout (short, abortable) → reason timeout, never throws", async () => {
    const hang: FetchLike = (_u, init) =>
      new Promise((_res, rej) => init.signal.addEventListener("abort", () => rej(init.signal.reason ?? Object.assign(new Error("aborted"), { name: "AbortError" }))));
    const t0 = Date.now();
    const r = await geocodeKoreanAddress(ADDR, { env: ENV, fetch: hang, timeoutMs: 30 });
    expect(r).toEqual({ ok: false, reason: "timeout" });
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(GEOCODE.TIMEOUT_MS).toBeLessThanOrEqual(3_000);
  });
  it("no key → no request at all", async () => {
    const f = vi.fn(mockFetch(doc("33.48", "126.48")));
    expect(await geocodeKoreanAddress(ADDR, { env: {}, fetch: f })).toEqual({ ok: false, reason: "no-key" });
    expect(await geocodeKoreanAddress(ADDR, { env: { KAKAO_REST_API_KEY: "  " }, fetch: f })).toEqual({ ok: false, reason: "no-key" });
    expect(f).not.toHaveBeenCalled();
    expect(kakaoRestKey({ KAKAO_REST_API_KEY: "CHANGE_ME" })).toBeNull();
    expect(geocodingEnabled(ENV)).toBe(true);
  });
  it("HTTP error, empty result, malformed body, network error", async () => {
    expect(await geocodeKoreanAddress(ADDR, { env: ENV, fetch: mockFetch({ msg: "unauthorized" }, 401) })).toEqual({ ok: false, reason: "http", status: 401 });
    expect(await geocodeKoreanAddress(ADDR, { env: ENV, fetch: mockFetch({ documents: [] }) })).toEqual({ ok: false, reason: "not-found" });
    expect(await geocodeKoreanAddress(ADDR, { env: ENV, fetch: mockFetch({}) })).toEqual({ ok: false, reason: "bad-response" });
    expect(await geocodeKoreanAddress(ADDR, { env: ENV, fetch: mockFetch(doc("abc", "126.48")) })).toEqual({ ok: false, reason: "bad-response" });
    const boom: FetchLike = async () => {
      throw new TypeError("fetch failed");
    };
    expect(await geocodeKoreanAddress(ADDR, { env: ENV, fetch: boom })).toEqual({ ok: false, reason: "error" });
    expect(await geocodeKoreanAddress("  ", { env: ENV, fetch: boom })).toEqual({ ok: false, reason: "no-address" });
  });
  it("query: parenthesised notes and the detail part after a comma are dropped", () => {
    expect(geocodeQuery("제주시 노형로 123, 302호 (노형동)")).toBe("제주시 노형로 123");
    expect(geocodeQuery("제주시 노형동 (예시)")).toBe("제주시 노형동");
    expect(geocodeQuery("  제주시\n연동  1 ")).toBe("제주시 연동 1");
    expect(addressHash(" 제주시  연동 1")).toBe(addressHash("제주시 연동 1"));
    expect(addressHash("")).toBeNull();
  });
});

// ── syncGeocode on an in-memory listing store ──
interface Row { id: string; addr: string | null; lat: string | null; lng: string | null; coordsSource: string | null; geocodeTriedAt: Date | null; geocodeAddrHash: string | null; createdAt: Date }
function fakeDb(rows: Row[]) {
  const audits: unknown[] = [];
  const match = (r: Row, w: Record<string, unknown>) => {
    if (w.id !== undefined && r.id !== w.id) return false;
    if (w.OR && !(w.OR as Record<string, unknown>[]).some((o) => Object.entries(o).every(([k, v]) => (r as unknown as Record<string, unknown>)[k] === v))) return false;
    return true;
  };
  const listing = {
    findUnique: async ({ where }: { where: { id: string } }) => {
      const r = rows.find((x) => x.id === where.id);
      return r ? { ...r } : null;
    },
    updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Partial<Row> }) => {
      let count = 0;
      for (const r of rows)
        if (match(r, where)) {
          Object.assign(r, data);
          count++;
        }
      return { count };
    },
    findMany: async ({ take }: { take: number }) => rows.filter((r) => r.lat === null && r.coordsSource === null && (!r.geocodeTriedAt || r.geocodeTriedAt.getTime() < Date.now() - GEOCODE.RETRY_AFTER_MS)).slice(0, take).map((r) => ({ id: r.id })),
  };
  const empty = { findMany: async () => [] };
  return { db: { listing, tour: empty, partner: empty, auditLog: { create: async (x: unknown) => void audits.push(x) } } as unknown as Db, audits };
}
const row = (id: string, o: Partial<Row> = {}): Row => ({ id, addr: ADDR, lat: null, lng: null, coordsSource: null, geocodeTriedAt: null, geocodeAddrHash: null, createdAt: new Date(), ...o });

describe("syncGeocode", () => {
  afterEach(() => vi.restoreAllMocks());

  it("no point + address → geocoded and stored with its source; audited without the address", async () => {
    const r = row("L1");
    const { db, audits } = fakeDb([r]);
    expect(await syncGeocode("listing", "L1", { env: ENV, fetch: mockFetch(doc("33.484211", "126.480731")) }, db)).toBe("geocoded");
    expect(r).toMatchObject({ lat: "33.484211", lng: "126.480731", coordsSource: "geocoded", geocodeAddrHash: addressHash(ADDR) });
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits)).not.toContain("노형로");
    // same address again → no request
    const f = vi.fn(mockFetch(doc("33.1", "126.1")));
    expect(await syncGeocode("listing", "L1", { env: ENV, fetch: f }, db)).toBe("unchanged");
    expect(f).not.toHaveBeenCalled();
  });

  it("a manual point is never overwritten (not even when the address changes)", async () => {
    const r = row("L2", { lat: "33.500000", lng: "126.500000", coordsSource: "manual", addr: "제주시 연동 9" });
    const { db } = fakeDb([r]);
    const f = vi.fn(mockFetch(doc("33.484211", "126.480731")));
    expect(await syncGeocode("listing", "L2", { env: ENV, fetch: f }, db)).toBe("manual");
    expect(f).not.toHaveBeenCalled();
    expect(r).toMatchObject({ lat: "33.500000", lng: "126.500000", coordsSource: "manual" });
    // legacy point without a source counts as manual too
    const legacy = row("L3", { lat: "33.5", lng: "126.5" });
    expect(await syncGeocode("listing", "L3", { env: ENV, fetch: f }, fakeDb([legacy]).db)).toBe("manual");
    expect(legacy.lat).toBe("33.5");
  });

  it("staff writes made while Kakao answers win (conditional write)", async () => {
    const r = row("L4");
    const { db } = fakeDb([r]);
    const racing: FetchLike = async () => {
      Object.assign(r, manualLocationData({ lat: "33.400000", lng: "126.400000" })); // staff saves a point meanwhile
      return { ok: true, status: 200, json: async () => doc("33.484211", "126.480731") };
    };
    expect(await syncGeocode("listing", "L4", { env: ENV, fetch: racing }, db)).toBe("manual");
    expect(r).toMatchObject({ lat: "33.400000", coordsSource: "manual" });
  });

  it("address changed → the geocoded pin is replaced; failure leaves no (wrong) pin", async () => {
    const r = row("L5", { lat: "33.484211", lng: "126.480731", coordsSource: "geocoded", geocodeAddrHash: addressHash(ADDR), geocodeTriedAt: new Date() });
    const { db } = fakeDb([r]);
    r.addr = "제주시 연동 9";
    expect(await syncGeocode("listing", "L5", { env: ENV, fetch: mockFetch(doc("33.488000", "126.490000")) }, db)).toBe("geocoded");
    expect(r).toMatchObject({ lat: "33.488000", lng: "126.490000", geocodeAddrHash: addressHash("제주시 연동 9") });
    r.addr = "서귀포시 어딘가";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await syncGeocode("listing", "L5", { env: ENV, fetch: mockFetch({ documents: [] }) }, db)).toBe("failed");
    expect(r).toMatchObject({ lat: null, lng: null, coordsSource: null, geocodeAddrHash: addressHash("서귀포시 어딘가") });
    expect(warn).toHaveBeenCalledWith("[geocode] listing L5: no point (not-found)");
    expect(warn.mock.calls.flat().join(" ")).not.toContain("서귀포");
  });

  it("address changed without a key → the geocoded pin is removed, nothing else", async () => {
    const r = row("L6", { lat: "33.484211", lng: "126.480731", coordsSource: "geocoded", geocodeAddrHash: addressHash("old") });
    expect(await syncGeocode("listing", "L6", { env: {} }, fakeDb([r]).db)).toBe("cleared");
    expect(r).toMatchObject({ lat: null, coordsSource: null });
    const r2 = row("L7");
    expect(await syncGeocode("listing", "L7", { env: {} }, fakeDb([r2]).db)).toBe("no-key");
    expect(r2.geocodeTriedAt).toBeNull();
  });

  it("timeout / failure: saved state untouched except the attempt; the same address is not retried on every save", async () => {
    const r = row("L8");
    const { db } = fakeDb([r]);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const t: FetchLike = async () => {
      throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    };
    expect(await syncGeocode("listing", "L8", { env: ENV, fetch: t }, db)).toBe("failed");
    expect(r.lat).toBeNull();
    expect(r.geocodeTriedAt).not.toBeNull();
    const f = vi.fn(mockFetch(doc("33.48", "126.48")));
    expect(await syncGeocode("listing", "L8", { env: ENV, fetch: f }, db)).toBe("unchanged");
    expect(f).not.toHaveBeenCalled();
    // after RETRY_AFTER_MS it is tried again
    expect(await syncGeocode("listing", "L8", { env: ENV, fetch: f, now: new Date(Date.now() + GEOCODE.RETRY_AFTER_MS + 1) }, db)).toBe("geocoded");
  });

  it("DB errors never escape (the save already happened)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const db = { listing: { findUnique: async () => { throw new Error("db down"); } } } as unknown as Db;
    expect(await syncGeocode("listing", "X", { env: ENV }, db)).toBe("failed");
  });

  it("manualLocationData: a staff point is manual; removing it resets the automatic state", () => {
    expect(manualLocationData({ lat: "33.4", lng: "126.4" })).toMatchObject({ coordsSource: "manual" });
    expect(manualLocationData(null)).toEqual({ lat: null, lng: null, coordsSource: null, geocodeTriedAt: null, geocodeAddrHash: null });
  });
});

describe("runGeocodeBackfill", () => {
  it("skipped without a key", async () => {
    expect(await runGeocodeBackfill({ env: {}, db: fakeDb([row("A")]).db })).toEqual({ skipped: "no-key" });
  });
  it("batch-limited with a pause between Kakao calls; address-less rows are marked examined", async () => {
    const rows = [row("A"), row("B", { addr: null }), row("C"), row("D"), row("E", { lat: "33.5", lng: "126.5", coordsSource: "manual" })];
    const { db } = fakeDb(rows);
    const sleeps: number[] = [];
    const r = await runGeocodeBackfill({ env: ENV, db, fetch: mockFetch(doc("33.484211", "126.480731")), batch: 3, delayMs: 300, sleep: async (ms) => void sleeps.push(ms) });
    expect(r).toEqual({ geocoded: 2, failed: 0, noAddress: 1, examined: 3 });
    expect(rows.map((x) => x.coordsSource)).toEqual(["geocoded", null, "geocoded", null, "manual"]);
    expect(rows[1]!.geocodeTriedAt).not.toBeNull();
    expect(sleeps).toEqual([300, 300]);
  });
});

describe("readiness line", () => {
  it("warns without the key (exact owner wording), ok with it", () => {
    expect(geocodeCheck({})).toMatchObject({ id: "geocode", level: "warn", title: "카카오 주소→좌표 키 미설정: 중국 지도 앱 자동 위치 표시 불가, 주소 검색·복사로 대체" });
    expect(geocodeCheck(ENV).level).toBe("ok");
    expect(JSON.stringify(geocodeCheck(ENV))).not.toContain(ENV.KAKAO_REST_API_KEY);
  });
});
