/**
 * In-memory fixed-window rate limiter (single app instance). Replace with Redis/DB when scaling out.
 */
type Bucket = { count: number; resetAt: number };
const buckets = new Map<string, Bucket>();
let lastSweep = 0;

export interface Limit {
  windowMs: number;
  max: number;
}

export function rateLimit(key: string, limit: Limit, now = Date.now()): { ok: boolean; retryAfterSec: number } {
  if (now - lastSweep > 60_000) {
    for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
    lastSweep = now;
  }
  let b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    b = { count: 0, resetAt: now + limit.windowMs };
    buckets.set(key, b);
  }
  b.count++;
  if (b.count > limit.max) return { ok: false, retryAfterSec: Math.ceil((b.resetAt - now) / 1000) };
  return { ok: true, retryAfterSec: 0 };
}

/** test helper */
export function _resetRateLimits() {
  buckets.clear();
}
