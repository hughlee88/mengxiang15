/**
 * Korean address → map point with the Kakao Local API (owner decision 2026-12-12), so the Chinese map apps (高德 / 百度)
 * get a pin without staff typing coordinates.
 *
 *   GET https://dapi.kakao.com/v2/local/search/address.json?query=<address>
 *   Authorization: KakaoAK <KAKAO_REST_API_KEY>
 *   → documents[0].y = latitude, documents[0].x = longitude (WGS-84, decimal strings)
 *
 * Optional: without KAKAO_REST_API_KEY nothing is called (customers still get address search links + copy buttons).
 * Server-side only, short timeout, never throws: a failure only means "no point". Results outside the Jeju box are
 * discarded. The address text is never logged (only the record id, by the caller). Kakao (Korea) is reachable from the
 * Seoul server; nothing here runs in the customer's browser.
 */
import { createHash } from "node:crypto";
import { decimalStringToE6, inJeju, type PointE6 } from "@/lib/geo";

export const GEOCODE = {
  ENDPOINT: "https://dapi.kakao.com/v2/local/search/address.json",
  /** per request; saving a record waits at most this long for the point */
  TIMEOUT_MS: 3_000,
  /** backfill (worker): records per tick and pause between Kakao calls */
  BACKFILL_BATCH: 10,
  BACKFILL_DELAY_MS: 300,
  /** a failed address is tried again (backfill) after this long */
  RETRY_AFTER_MS: 7 * 24 * 60 * 60_000,
  /** longest query sent */
  MAX_QUERY: 120,
} as const;

type Env = Record<string, string | undefined>;
export type FetchLike = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export type GeocodeFailure = "no-key" | "no-address" | "timeout" | "http" | "bad-response" | "not-found" | "out-of-bounds" | "error";
export type GeocodeResult = { ok: true; point: PointE6 } | { ok: false; reason: GeocodeFailure; status?: number };

/** the REST key, or null when not configured */
export function kakaoRestKey(env: Env = process.env): string | null {
  const k = env.KAKAO_REST_API_KEY?.trim();
  return k && k !== "CHANGE_ME" ? k : null;
}

export function geocodingEnabled(env: Env = process.env): boolean {
  return kakaoRestKey(env) !== null;
}

/** the stored Korean address as one line ("" = none) */
export function normalizeAddress(a: string | null | undefined): string {
  return (a ?? "").replace(/\s+/g, " ").trim();
}

/**
 * What is sent to Kakao: the address without notes Kakao's address search does not understand — parenthesised
 * references ("(노형동)", "(예시)") and the detail part after the first comma ("…, 302호").
 */
export function geocodeQuery(address: string | null | undefined): string {
  const a = normalizeAddress(address)
    .replace(/[(（][^)）]*[)）]/g, " ")
    .split(/[,，]/)[0]!
    .replace(/\s+/g, " ")
    .trim();
  return a.slice(0, GEOCODE.MAX_QUERY);
}

/** hash of the normalized address (stored instead of the text to notice address changes) */
export function addressHash(address: string | null | undefined): string | null {
  const a = normalizeAddress(address);
  return a ? createHash("sha256").update(a).digest("hex").slice(0, 32) : null;
}

export async function geocodeKoreanAddress(address: string | null | undefined, opts: { env?: Env; fetch?: FetchLike; timeoutMs?: number } = {}): Promise<GeocodeResult> {
  const key = kakaoRestKey(opts.env);
  if (!key) return { ok: false, reason: "no-key" };
  const q = geocodeQuery(address);
  if (!q) return { ok: false, reason: "no-address" };
  const f = opts.fetch ?? (globalThis.fetch as unknown as FetchLike);
  try {
    const res = await f(`${GEOCODE.ENDPOINT}?query=${encodeURIComponent(q)}`, {
      headers: { Authorization: `KakaoAK ${key}`, Accept: "application/json" },
      signal: AbortSignal.timeout(opts.timeoutMs ?? GEOCODE.TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, reason: "http", status: res.status };
    const body = (await res.json()) as { documents?: { x?: unknown; y?: unknown }[] } | null;
    if (!body || !Array.isArray(body.documents)) return { ok: false, reason: "bad-response" };
    const d = body.documents[0];
    if (!d) return { ok: false, reason: "not-found" };
    const latE6 = typeof d.y === "string" ? decimalStringToE6(d.y) : null;
    const lngE6 = typeof d.x === "string" ? decimalStringToE6(d.x) : null;
    if (latE6 === null || lngE6 === null) return { ok: false, reason: "bad-response" };
    const point = { latE6, lngE6 };
    return inJeju(point) ? { ok: true, point } : { ok: false, reason: "out-of-bounds" };
  } catch (e) {
    const name = e instanceof Error ? e.name : "";
    return { ok: false, reason: name === "TimeoutError" || name === "AbortError" ? "timeout" : "error" };
  }
}

/** geo columns of a listing / tour / partner */
export interface GeoRow {
  lat: { toString(): string } | null;
  lng: { toString(): string } | null;
  coordsSource: string | null;
  geocodeTriedAt: Date | null;
  geocodeAddrHash: string | null;
}

/** staff view: how the point was set ("manual" | "geocoded"), or why there is none ("notFound" = automatic search failed) */
export function coordsStatusOf(r: GeoRow, address: string | null | undefined): "manual" | "geocoded" | "notFound" | "none" {
  const hasPoint = r.lat !== null && r.lng !== null;
  if (hasPoint) return r.coordsSource === "geocoded" ? "geocoded" : "manual";
  const h = addressHash(address);
  return h !== null && r.geocodeTriedAt && r.geocodeAddrHash === h ? "notFound" : "none";
}
