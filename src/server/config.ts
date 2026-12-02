/**
 * Security / operational constants that are NOT business settings.
 * Business values (fee rates, split ratios, incentives, max listings, video max seconds…) live in the
 * `settings` table — see src/server/settings.ts.
 */
export const AUTH = {
  /** failed logins before the account is locked */
  LOCKOUT_MAX_ATTEMPTS: 5,
  /** lock duration */
  LOCKOUT_MINUTES: 15,
  /** session lifetime */
  STAFF_SESSION_HOURS: 12,
  CUSTOMER_SESSION_DAYS: 30,
  /** refresh sessions.last_seen_at at most this often */
  SESSION_TOUCH_MINUTES: 5,
  /** per-IP in-memory rate limit for login/register endpoints */
  LOGIN_RATE_LIMIT: { windowMs: 60_000, max: 10 },
  REGISTER_RATE_LIMIT: { windowMs: 60 * 60_000, max: 10 },
  PASSWORD_MIN: 10,
  PASSWORD_MAX: 128,
  PIN_MIN: 4,
  PIN_MAX: 6,
} as const;

export const COOKIES = {
  /** __Host- prefix requires Secure, so it is only used in production */
  session: process.env.NODE_ENV === "production" ? "__Host-m15_session" : "m15_session",
  visitor: "m15_vid",
} as const;

export const UPLOAD = {
  PHOTO_MAX_BYTES: 15 * 1024 * 1024,
  VIDEO_MAX_BYTES: 200 * 1024 * 1024,
  PHOTO_MIME: ["image/jpeg", "image/png", "image/webp"],
  VIDEO_MIME: ["video/mp4", "video/quicktime", "video/webm"],
  FFPROBE_TIMEOUT_MS: 15_000,
} as const;

export const isProd = () => process.env.NODE_ENV === "production";

/** Abuse limits for public tracking / inquiry endpoints (security, not business values). In-memory per instance. */
export const PUBLIC_LIMITS = {
  /** inquiry submissions per IP */
  INQUIRY_PER_IP: { windowMs: 60 * 60_000, max: 20 },
  /** inquiry submissions per visitor cookie */
  INQUIRY_PER_VISITOR: { windowMs: 10 * 60_000, max: 5 },
  /** page-view beacons per visitor (or IP when there is no cookie) */
  PAGE_VIEW: { windowMs: 60_000, max: 60 },
  /** QR scans recorded per IP (dedupe per visitor+store is a setting) */
  SCAN_PER_IP: { windowMs: 60_000, max: 30 },
} as const;

/** Notification outbox delivery (technical retry policy). */
export const NOTIFY = {
  MAX_ATTEMPTS: 5,
  /** retry delay = BACKOFF_BASE_MS × 2^(attempts-1) */
  BACKOFF_BASE_MS: 60_000,
  /** a claimed notification whose worker died is retried after this long */
  CLAIM_STALE_MS: 10 * 60_000,
  BATCH: 50,
} as const;

/** QR images (technical bounds, not business values). */
export const QR = {
  PNG_DEFAULT_SIZE: 512,
  PNG_MIN_SIZE: 128,
  PNG_MAX_SIZE: 2048,
  /** max stores in one bulk PDF */
  BULK_MAX: 200,
} as const;
