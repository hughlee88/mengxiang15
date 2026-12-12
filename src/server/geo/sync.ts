/**
 * Automatic coordinates of listings / tours / partners (owner decision 2026-12-12).
 *
 * coords_source:
 *  - "manual"   staff entered the point (지도 좌표) — NEVER overwritten or cleared by the geocoder
 *  - "geocoded" found from the Korean address (Kakao Local API, ./geocode.ts) — re-geocoded when the address changes
 *  - null       no point
 *
 * syncGeocode(kind, id) is idempotent and is called after every staff save (create / update / import) and by the
 * worker backfill. It never throws: a failure / timeout only leaves the record without a point and logs a warning with
 * the record id (never the address). The address text itself is not stored again — only a hash, to notice changes.
 * Writes are conditional (coords_source not 'manual'), so a staff edit racing with a geocode always wins.
 */
import { formatE6 } from "@/lib/geo";
import { getDb, type Db } from "../db";
import { writeAudit } from "../audit";
import { cleanExtra } from "../content/i18n";
import { GEOCODE, addressHash, geocodeKoreanAddress, kakaoRestKey, normalizeAddress, type FetchLike, type GeoRow } from "./geocode";

export type GeoKind = "listing" | "tour" | "partner";
export const GEO_KINDS: readonly GeoKind[] = ["listing", "tour", "partner"];
export type CoordsSource = "manual" | "geocoded";

type Env = Record<string, string | undefined>;
export interface SyncOpts {
  env?: Env;
  fetch?: FetchLike;
  now?: Date;
  /** backfill: also mark address-less records as examined (so they are not scanned every tick) */
  markEmpty?: boolean;
}

export type SyncOutcome = "manual" | "unchanged" | "geocoded" | "failed" | "cleared" | "no-key" | "no-address" | "missing";


const GEO_SELECT = { lat: true, lng: true, coordsSource: true, geocodeTriedAt: true, geocodeAddrHash: true } as const;
const CONTENT_TYPE = { tour: "TOUR", partner: "PARTNER" } as const;

/** the record's geo columns + its Korean address (listing legal 소재지 / tour·partner ko `address`); null = no record */
async function loadGeo(db: Db, kind: GeoKind, id: string): Promise<(GeoRow & { address: string }) | null> {
  if (kind === "listing") {
    const r = await db.listing.findUnique({ where: { id }, select: { ...GEO_SELECT, addr: true } });
    return r ? { ...r, address: normalizeAddress(r.addr) } : null;
  }
  const r = kind === "tour" ? await db.tour.findUnique({ where: { id }, select: GEO_SELECT }) : await db.partner.findUnique({ where: { id }, select: GEO_SELECT });
  if (!r) return null;
  const ko = await db.contentI18n.findUnique({ where: { ownerType_ownerId_lang: { ownerType: CONTENT_TYPE[kind], ownerId: id, lang: "ko" } }, select: { extra: true } });
  return { ...r, address: normalizeAddress(ko ? cleanExtra(CONTENT_TYPE[kind], ko.extra).address : "") };
}

/** conditional write: never touches a record whose point staff entered meanwhile */
async function writeGeo(db: Db, kind: GeoKind, id: string, data: Record<string, unknown>): Promise<number> {
  const where = { id, OR: [{ coordsSource: null }, { coordsSource: "geocoded" }] };
  const d = data as never;
  if (kind === "listing") return (await db.listing.updateMany({ where, data: d })).count;
  if (kind === "tour") return (await db.tour.updateMany({ where, data: d })).count;
  return (await db.partner.updateMany({ where, data: d })).count;
}

export async function syncGeocode(kind: GeoKind, id: string, opts: SyncOpts = {}, db: Db = getDb()): Promise<SyncOutcome> {
  try {
    return await syncInner(db, kind, id, opts);
  } catch (e) {
    console.warn(`[geocode] ${kind} ${id}: sync failed (${e instanceof Error ? e.name : "error"})`);
    return "failed";
  }
}

async function syncInner(db: Db, kind: GeoKind, id: string, opts: SyncOpts): Promise<SyncOutcome> {
  const row = await loadGeo(db, kind, id);
  if (!row) return "missing";
  const hasPoint = row.lat !== null && row.lng !== null;
  // staff point (or a legacy point without a source) → manual wins
  if (row.coordsSource === "manual" || (hasPoint && row.coordsSource !== "geocoded")) return "manual";
  const now = opts.now ?? new Date();
  const h = addressHash(row.address);
  if (hasPoint && h !== null && h === row.geocodeAddrHash) return "unchanged";

  let cleared = false;
  if (hasPoint) {
    // geocoded from another (or no) address → that pin is wrong now
    await writeGeo(db, kind, id, { lat: null, lng: null, coordsSource: null });
    cleared = true;
  }
  if (h === null) {
    if (opts.markEmpty || cleared) await writeGeo(db, kind, id, { geocodeTriedAt: now, geocodeAddrHash: null });
    return cleared ? "cleared" : "no-address";
  }
  if (!kakaoRestKey(opts.env)) return cleared ? "cleared" : "no-key";
  // the same address failed recently → do not call Kakao again on every save (the backfill retries later)
  if (h === row.geocodeAddrHash && row.geocodeTriedAt && now.getTime() - row.geocodeTriedAt.getTime() < GEOCODE.RETRY_AFTER_MS) return cleared ? "cleared" : "unchanged";

  const r = await geocodeKoreanAddress(row.address, { env: opts.env, fetch: opts.fetch });
  if (!r.ok) {
    console.warn(`[geocode] ${kind} ${id}: no point (${r.reason}${r.status ? ` ${r.status}` : ""})`);
    await writeGeo(db, kind, id, { geocodeTriedAt: now, geocodeAddrHash: h });
    return "failed";
  }
  const lat = formatE6(r.point.latE6);
  const lng = formatE6(r.point.lngE6);
  const n = await writeGeo(db, kind, id, { lat, lng, coordsSource: "geocoded", geocodeTriedAt: now, geocodeAddrHash: h });
  if (!n) return "manual";
  await writeAudit(db, { actor: null, action: "geo.geocoded", targetType: kind, targetId: id, after: { lat, lng, coordsSource: "geocoded" } });
  return "geocoded";
}

/**
 * Worker backfill: fills missing points of existing records, a few per tick with a pause between Kakao calls
 * (rate limit). Skipped without the key. Candidates: no point, not manual, never tried or tried before RETRY_AFTER_MS.
 */
export async function runGeocodeBackfill(opts: SyncOpts & { db?: Db; batch?: number; delayMs?: number; sleep?: (ms: number) => Promise<void> } = {}) {
  const env = opts.env ?? process.env;
  if (!kakaoRestKey(env)) return { skipped: "no-key" as const };
  const db = opts.db ?? getDb();
  const now = opts.now ?? new Date();
  const batch = opts.batch ?? GEOCODE.BACKFILL_BATCH;
  const delay = opts.delayMs ?? GEOCODE.BACKFILL_DELAY_MS;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const where = { lat: null, coordsSource: null, OR: [{ geocodeTriedAt: null }, { geocodeTriedAt: { lt: new Date(now.getTime() - GEOCODE.RETRY_AFTER_MS) } }] };
  const sel = { select: { id: true }, orderBy: { createdAt: "asc" as const } };
  const counts: Record<SyncOutcome, number> = { manual: 0, unchanged: 0, geocoded: 0, failed: 0, cleared: 0, "no-key": 0, "no-address": 0, missing: 0 };
  let left = batch;
  let calls = 0;
  for (const kind of GEO_KINDS) {
    if (left <= 0) break;
    const ids =
      kind === "listing"
        ? await db.listing.findMany({ where, ...sel, take: left })
        : kind === "tour"
          ? await db.tour.findMany({ where, ...sel, take: left })
          : await db.partner.findMany({ where, ...sel, take: left });
    for (const { id } of ids) {
      left--;
      if (calls > 0 && delay > 0) await sleep(delay);
      const out = await syncGeocode(kind, id, { env, fetch: opts.fetch, now, markEmpty: true }, db);
      if (out === "geocoded" || out === "failed") calls++;
      counts[out]++;
    }
  }
  return { geocoded: counts.geocoded, failed: counts.failed, noAddress: counts["no-address"], examined: batch - left };
}

/** coords_source + point to write when staff sets / removes the point (null = removed → automatic may take over) */
export function manualLocationData(next: { lat: string; lng: string } | null) {
  return next
    ? { lat: next.lat, lng: next.lng, coordsSource: "manual" as const, geocodeTriedAt: null, geocodeAddrHash: null }
    : { lat: null, lng: null, coordsSource: null, geocodeTriedAt: null, geocodeAddrHash: null };
}
