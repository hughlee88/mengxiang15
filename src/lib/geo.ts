/**
 * Map coordinates (WGS-84, decimal degrees) of listings / tours / partners (owner decisions 2026-12-10 and 2026-12-12):
 *  - parsing what staff paste into "지도 좌표" ("33.489011, 126.498302", Google Maps right-click copy, a Naver / Kakao
 *    map URL with the point in it, or degrees-minutes-seconds), loose Jeju range check
 *  - all points are public and exact (2026-12-12: the ~500 m approximation of listings was cancelled)
 *  - "open in map app" links for customers: plain https links opened in a new tab. No map script, SDK or iframe is ever
 *    loaded on customer pages (China access rule, HANDOFF 2.11) and no Google service is used. Without a point the
 *    Korean map apps get an address search link (Naver / Kakao); the Chinese apps need a point.
 *
 * Internally a coordinate is an integer number of micro-degrees (1e-6° ≈ 0.1 m), so rounding and snapping are exact
 * integer operations. DB columns are DECIMAL(9,6) (written with formatE6, read back with decimalToE6).
 */

/** a point in micro-degrees (integers) */
export interface PointE6 {
  latE6: number;
  lngE6: number;
}

/** a point in decimal degrees (API / JSON) */
export interface LatLng {
  lat: number;
  lng: number;
}

/** loose Jeju box (micro-degrees, inclusive): lat 33.0–34.0, lng 126.0–127.0 */
export const JEJU_BOUNDS_E6 = { latMin: 33_000_000, latMax: 34_000_000, lngMin: 126_000_000, lngMax: 127_000_000 } as const;

export const COORD_PARSE_ERROR = "좌표를 읽을 수 없습니다. '33.489011, 126.498302'처럼 위도, 경도 순서로 입력하세요.";
export const COORD_RANGE_ERROR = "좌표가 제주 범위를 벗어났습니다. 위도는 33.0~34.0, 경도는 126.0~127.0 사이여야 합니다.";

export type ParseResult = { ok: true; value: PointE6 | null } | { ok: false; error: string };

const DEC_RE = /^([+-]?)(\d{1,3})(?:\.(\d+))?$/;

/** decimal string ("33.4890115") → micro-degrees, rounded half up at the 7th decimal (no floating point). null = not a number */
export function decimalStringToE6(s: string): number | null {
  const m = DEC_RE.exec(s.trim());
  if (!m) return null;
  const frac = (m[3] ?? "").padEnd(7, "0");
  let v = Number(m[2]) * 1_000_000 + Number(frac.slice(0, 6));
  if (Number(frac[6]) >= 5) v += 1;
  return m[1] === "-" ? -v : v;
}

/** Prisma Decimal / string / number from the DB → micro-degrees (null stays null) */
export function decimalToE6(d: { toString(): string } | string | number | null | undefined): number | null {
  if (d === null || d === undefined) return null;
  if (typeof d === "number") return Number.isFinite(d) ? Math.round(d * 1_000_000) : null;
  return decimalStringToE6(d.toString());
}

/** micro-degrees → "33.489011" (always 6 decimals; DECIMAL(9,6) column value) */
export function formatE6(e6: number): string {
  const neg = e6 < 0;
  const a = Math.abs(Math.trunc(e6));
  const s = `${Math.floor(a / 1_000_000)}.${String(a % 1_000_000).padStart(6, "0")}`;
  return neg ? `-${s}` : s;
}

/** micro-degrees → decimal degrees for JSON (shortest decimal of the 6-place value) */
export function e6ToNumber(e6: number): number {
  return Number(formatE6(e6));
}

export function toLatLng(p: PointE6): LatLng {
  return { lat: e6ToNumber(p.latE6), lng: e6ToNumber(p.lngE6) };
}

export function fromLatLng(p: LatLng): PointE6 {
  return { latE6: Math.round(p.lat * 1_000_000), lngE6: Math.round(p.lng * 1_000_000) };
}

/** both columns of a row → point; null unless both are set */
export function pointOf(row: { lat?: { toString(): string } | null; lng?: { toString(): string } | null }): PointE6 | null {
  const latE6 = decimalToE6(row.lat ?? null);
  const lngE6 = decimalToE6(row.lng ?? null);
  return latE6 === null || lngE6 === null ? null : { latE6, lngE6 };
}

export function inJeju(p: PointE6): boolean {
  const b = JEJU_BOUNDS_E6;
  return p.latE6 >= b.latMin && p.latE6 <= b.latMax && p.lngE6 >= b.lngMin && p.lngE6 <= b.lngMax;
}

const isLatE6 = (v: number) => v >= JEJU_BOUNDS_E6.latMin && v <= JEJU_BOUNDS_E6.latMax;
const isLngE6 = (v: number) => v >= JEJU_BOUNDS_E6.lngMin && v <= JEJU_BOUNDS_E6.lngMax;

/** "33°29'20.4"N 126°29'53.9"E" (Google Maps / GPS style) → point, or null when the text has no such pair */
function parseDms(s: string): PointE6 | null {
  const re = /(\d{1,3})\s*[°º]\s*(\d{1,2})\s*['′’]\s*(\d{1,2}(?:\.\d+)?)\s*(?:["″”]|'')?\s*([NSEW])/gi;
  let lat: number | null = null;
  let lng: number | null = null;
  for (const m of s.matchAll(re)) {
    const v = Math.round(Number(m[1]) * 1_000_000 + (Number(m[2]) * 1_000_000) / 60 + (Number(m[3]) * 1_000_000) / 3600);
    const h = m[4]!.toUpperCase();
    if (h === "N" || h === "S") lat = h === "S" ? -v : v;
    else lng = h === "W" ? -v : v;
  }
  return lat !== null && lng !== null ? { latE6: lat, lngE6: lng } : null;
}

/**
 * Staff input → point (micro-degrees). Accepts:
 *  - "33.489011, 126.498302" (Google Maps right-click copy), "33.489011 126.498302", "(33.489011, 126.498302)"
 *  - the same pair in longitude-first order (Jeju latitudes and longitudes cannot be confused)
 *  - any pasted text / URL holding the pair, e.g. https://map.kakao.com/link/map/이름,33.45,126.57,
 *    https://map.naver.com/p?c=126.57,33.45,15,0,0,0,dh, …?lat=33.45&lng=126.57
 *  - degrees-minutes-seconds: 33°29'20.4"N 126°29'53.9"E
 * "" → { ok: true, value: null } (no location). Out of the Jeju box → COORD_RANGE_ERROR.
 */
export function parseCoordinates(input: string | null | undefined): ParseResult {
  let s = (input ?? "").trim();
  if (!s) return { ok: true, value: null };
  if (s.length > 2000) return { ok: false, error: COORD_PARSE_ERROR };
  try {
    s = decodeURIComponent(s);
  } catch {
    // not URI-encoded — use as is
  }
  const dms = parseDms(s);
  if (dms) return inJeju(dms) ? { ok: true, value: dms } : { ok: false, error: COORD_RANGE_ERROR };

  const nums = [...s.matchAll(/(?<![\w.])-?\d{1,3}(?:\.\d+)?(?![\d])/g)].map((m) => decimalStringToE6(m[0])).filter((v): v is number => v !== null);
  for (let i = 0; i + 1 < nums.length; i++) {
    const a = nums[i]!;
    const b = nums[i + 1]!;
    if (isLatE6(a) && isLngE6(b)) return { ok: true, value: { latE6: a, lngE6: b } };
    if (isLngE6(a) && isLatE6(b)) return { ok: true, value: { latE6: b, lngE6: a } };
  }
  // a plausible pair somewhere else on earth → range error (more helpful than "cannot read")
  for (let i = 0; i + 1 < nums.length; i++) {
    const a = nums[i]!;
    const b = nums[i + 1]!;
    if (Math.abs(a) <= 90_000_000 && Math.abs(b) <= 180_000_000 && (a % 1_000_000 !== 0 || b % 1_000_000 !== 0)) return { ok: false, error: COORD_RANGE_ERROR };
  }
  return { ok: false, error: COORD_PARSE_ERROR };
}

/** API body value → point: null / "" = remove; {lat, lng} numbers or a string accepted by parseCoordinates */
export function parseLocationInput(v: unknown): ParseResult {
  if (v === null || v === undefined || v === "") return { ok: true, value: null };
  if (typeof v === "string") return parseCoordinates(v);
  if (typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o);
    if (keys.length !== 2 || !keys.includes("lat") || !keys.includes("lng")) return { ok: false, error: COORD_PARSE_ERROR };
    const lat = typeof o.lat === "number" ? decimalToE6(o.lat) : typeof o.lat === "string" ? decimalStringToE6(o.lat) : null;
    const lng = typeof o.lng === "number" ? decimalToE6(o.lng) : typeof o.lng === "string" ? decimalStringToE6(o.lng) : null;
    if (lat === null || lng === null) return { ok: false, error: COORD_PARSE_ERROR };
    const p = { latE6: lat, lngE6: lng };
    return inJeju(p) ? { ok: true, value: p } : { ok: false, error: COORD_RANGE_ERROR };
  }
  return { ok: false, error: COORD_PARSE_ERROR };
}

/** "33.489011, 126.498302" (editor value) */
export function formatPoint(p: PointE6 | LatLng | null | undefined): string {
  if (!p) return "";
  const q = "latE6" in p ? p : fromLatLng(p);
  return `${formatE6(q.latE6)}, ${formatE6(q.lngE6)}`;
}

// ───────────────────────────── map app links ─────────────────────────────
// Formats (not verifiable from the build environment — map hosts are blocked there; see the reports of 2026-12-10/12):
//  - Amap URI API marker:  https://uri.amap.com/marker?position=<lng>,<lat>&name=…&coordinate=wgs84&callnative=1
//  - Baidu URI API marker: https://api.map.baidu.com/marker?location=<lat>,<lng>&title=…&content=…&output=html&coord_type=wgs84&src=…
//  - Naver Map web:        https://map.naver.com/p?c=<lng>,<lat>,17,0,0,0,dh  (centers the map; no label parameter)
//                          https://map.naver.com/p/search/<address>          (address search, no point)
//  - Kakao Map:            https://map.kakao.com/link/map/<name>,<lat>,<lng>  (pin with a label)
//                          https://map.kakao.com/link/search/<address>        (address search, no point)

/** Baidu requires a caller id "webapp.<company>.<app>" (no user data) */
export const BAIDU_SRC = "webapp.mengxiang15.web";

/** Chinese map apps: need a point (no reliable address search link for Korean addresses) */
export type CnMapApp = "amap" | "baidu";
export const CN_MAP_APPS: readonly CnMapApp[] = ["amap", "baidu"];
/** Korean map apps: a point, or else a search for the registered Korean address */
export type KoMapApp = "naver" | "kakao";
export const KO_MAP_APPS: readonly KoMapApp[] = ["naver", "kakao"];
export type MapApp = CnMapApp | KoMapApp;

/** label passed to map apps: single line, ≤ 40 chars, never empty */
export function mapLabel(name: string | null | undefined, fallback = "位置"): string {
  const s = (name ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
  return s || fallback;
}

const pt = (p: LatLng) => {
  const q = fromLatLng(p);
  return { lat: formatE6(q.latE6), lng: formatE6(q.lngE6) };
};

export function amapUrl(p: LatLng, name: string): string {
  const { lat, lng } = pt(p);
  return `https://uri.amap.com/marker?position=${lng},${lat}&name=${encodeURIComponent(mapLabel(name))}&coordinate=wgs84&callnative=1`;
}

export function baiduUrl(p: LatLng, name: string): string {
  const { lat, lng } = pt(p);
  const n = encodeURIComponent(mapLabel(name));
  return `https://api.map.baidu.com/marker?location=${lat},${lng}&title=${n}&content=${n}&output=html&coord_type=wgs84&src=${BAIDU_SRC}`;
}

/** Naver Map web: centers on the point */
export function naverUrl(p: LatLng): string {
  const { lat, lng } = pt(p);
  return `https://map.naver.com/p?c=${lng},${lat},17,0,0,0,dh`;
}

/** Kakao Map pin with a label (commas would split the path, so they become spaces) */
export function kakaoUrl(p: LatLng, name: string): string {
  const { lat, lng } = pt(p);
  return `https://map.kakao.com/link/map/${encodeURIComponent(mapLabel(name, "위치").replace(/,/g, " "))},${lat},${lng}`;
}

/** address text for a search link: single line, ≤ 200 chars; "" = none */
export function searchAddress(address: string | null | undefined): string {
  return (address ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
}

/** Naver Map address search (no point); null when there is no address */
export function naverSearchUrl(address: string | null | undefined): string | null {
  const a = searchAddress(address);
  return a ? `https://map.naver.com/p/search/${encodeURIComponent(a)}` : null;
}

/** Kakao Map address search (no point); null when there is no address */
export function kakaoSearchUrl(address: string | null | undefined): string | null {
  const a = searchAddress(address);
  return a ? `https://map.kakao.com/link/search/${encodeURIComponent(a)}` : null;
}

export function cnMapUrl(app: CnMapApp, p: LatLng, name: string): string {
  return app === "amap" ? amapUrl(p, name) : baiduUrl(p, name);
}

/** Korean map app link: the point when there is one, else a search for the Korean address; null = neither */
export function koMapUrl(app: KoMapApp, p: LatLng | null | undefined, name: string, addressKo: string | null | undefined): string | null {
  if (p) return app === "naver" ? naverUrl(p) : kakaoUrl(p, name);
  return app === "naver" ? naverSearchUrl(addressKo) : kakaoSearchUrl(addressKo);
}

/**
 * The customer location block (MapButtons) of a place. Pure, so the copy / link rules are unit-tested:
 *  - Chinese apps (高德 / 百度): only with a point; without one `cnHint` tells the customer to paste an address into the
 *    app's search box (only when there is an address to copy)
 *  - Korean apps (Naver / Kakao): the point, else a search for the Korean address
 *  - copyZh: the published Chinese address (hidden when none or identical to the Korean text); copyKo: the Korean original
 */
export interface PlaceLinks {
  cn: { app: CnMapApp; url: string }[];
  ko: { app: KoMapApp; url: string }[];
  cnHint: boolean;
  copyZh: string | null;
  copyKo: string | null;
}

export function placeLinks(x: { point: LatLng | null | undefined; name: string; addressKo?: string | null; addressZh?: string | null }): PlaceLinks {
  const ko = x.addressKo?.trim() || null;
  const zh0 = x.addressZh?.trim() || null;
  const zh = zh0 && zh0 !== ko ? zh0 : null;
  const p = x.point ?? null;
  const cn = p ? CN_MAP_APPS.map((app) => ({ app, url: cnMapUrl(app, p, x.name) })) : [];
  const koLinks = KO_MAP_APPS.map((app) => ({ app, url: koMapUrl(app, p, x.name, ko) })).filter((l): l is { app: KoMapApp; url: string } => !!l.url);
  return { cn, ko: koLinks, cnHint: !p && !!(zh || ko), copyZh: zh, copyKo: ko };
}
