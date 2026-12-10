/**
 * Security / operational constants that are NOT business settings.
 * Business values (fee rates, split ratios, incentives, max listings, video max seconds…) live in the
 * `settings` table — see src/server/settings.ts.
 */
import { PASSWORD_MAX, PASSWORD_MIN } from "@/lib/password-rules";
import { PIN_LENGTH, PIN_LOGIN_MIN } from "@/lib/pin-rules";
import { sessionCookieName, secureCookiesEnabled } from "./trial";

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
  PASSWORD_MIN,
  PASSWORD_MAX,
  /** customer PIN: new PINs exactly PIN_LENGTH digits; login also accepts older PIN_LOGIN_MIN… digit PINs (src/lib/pin-rules.ts) */
  PIN_LENGTH,
  PIN_LOGIN_MIN,
} as const;

export const COOKIES = {
  /**
   * __Host- prefix requires Secure, so it is only used in production — and not under TRIAL_MODE=1 (http on the LAN).
   * Read per request (getter) so the same build serves both modes; see src/server/trial.ts.
   */
  get session(): string {
    return sessionCookieName();
  },
  visitor: "m15_vid",
} as const;

/** `secure` flag of every cookie we set: production without TRIAL_MODE */
export const secureCookies = () => secureCookiesEnabled();

export const UPLOAD = {
  PHOTO_MAX_BYTES: 15 * 1024 * 1024,
  VIDEO_MAX_BYTES: 200 * 1024 * 1024,
  PHOTO_MIME: ["image/jpeg", "image/png", "image/webp"],
  VIDEO_MIME: ["video/mp4", "video/quicktime", "video/webm"],
  FFPROBE_TIMEOUT_MS: 15_000,
} as const;

/** Abuse limits for public tracking / inquiry endpoints (security, not business values). In-memory per instance. */
export const PUBLIC_LIMITS = {
  /** inquiry submissions per IP */
  INQUIRY_PER_IP: { windowMs: 60 * 60_000, max: 20 },
  /** inquiry submissions per visitor cookie */
  INQUIRY_PER_VISITOR: { windowMs: 10 * 60_000, max: 5 },
  /** page-view beacons per visitor (or IP when there is no cookie) */
  PAGE_VIEW: { windowMs: 60_000, max: 60 },
  /** page views per IP (generous: hotel Wi-Fi and mobile carriers put many visitors behind one IP) */
  PAGE_VIEW_IP: { windowMs: 60_000, max: 600 },
  /** QR scans recorded per IP (dedupe per visitor+store is a setting) */
  SCAN_PER_IP: { windowMs: 60_000, max: 30 },
  /** 我要卖 photo uploads per IP / per visitor cookie (each upload runs ffmpeg) */
  SELL_PHOTO_PER_IP: { windowMs: 60 * 60_000, max: 30 },
  SELL_PHOTO_PER_VISITOR: { windowMs: 10 * 60_000, max: 10 },
} as const;

/**
 * 我要卖 photo upload (anonymous) — technical bounds. The business limits (max count, max bytes) are the settings
 * sellRequest.maxPhotos / sellRequest.photoMaxBytes.
 */
export const SELL_PHOTO = {
  /** an upload token can be used in a submission for this long */
  TOKEN_TTL_MS: 2 * 60 * 60_000,
  /** unlinked uploads (form abandoned) are deleted by the worker after this long */
  UNUSED_RETENTION_MS: 24 * 60 * 60_000,
  /** unlinked uploads one visitor may hold at once (DB check, survives restarts) */
  MAX_PENDING_PER_VISITOR: 12,
  /** multipart overhead allowed on top of the file size limit (boundary, part headers) */
  MULTIPART_SLACK_BYTES: 64 * 1024,
  /** photos processed at the same time per app instance (ffmpeg is CPU heavy) */
  MAX_CONCURRENT: 2,
  /** rows deleted per worker tick */
  CLEANUP_BATCH: 200,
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

/**
 * Media processing (HANDOFF 2.9 / 5장 동영상) — technical encoder settings, not business values. The video length
 * limit is the business setting `media.video.maxSeconds` (settings table).
 * ffmpeg JPEG quality is a qscale (2 = best … 31): 4 ≈ IJG quality 85, 5 ≈ 80.
 */
export const MEDIA_PROCESS = {
  VIDEO: {
    /** output bounds: long side ≤ 1280, short side ≤ 720 (aspect kept, even dimensions) */
    MAX_LONG: 1280,
    MAX_SHORT: 720,
    CODEC: "libx264",
    PRESET: "veryfast",
    /** H.264 constant rate factor (lower = better/larger) */
    CRF: 26,
    /** bitrate ceiling so real phone footage stays small on roaming networks (China-access check) */
    MAXRATE: "1500k",
    BUFSIZE: "3000k",
    PROFILE: "high",
    /** frame rate cap (phones record 60 fps) */
    MAX_FPS: 30,
    AUDIO_BITRATE: "96k",
    AUDIO_CHANNELS: 2,
    /** poster frame: at this second (first frame when the clip is shorter than 2× this) */
    POSTER_AT_SEC: 1,
    POSTER_MAX_WIDTH: 720,
    POSTER_QSCALE: 5,
    /** kill ffmpeg after this long (one ≤ 40 s clip takes seconds; a 2 GiB 4K source may take minutes) */
    TIMEOUT_MS: 15 * 60_000,
    /** videos per worker tick (CPU heavy — one at a time keeps the web container responsive) */
    BATCH: 1,
  },
  PHOTO: {
    /** photos whose long side is larger are downscaled (JPEG/WebP re-encoded, PNG stays PNG).
     *  1280 px covers a 430 px-wide phone screen at 3x density; was 2048 (China-access check: first slide too heavy). */
    MAX_LONG: 1280,
    JPEG_QSCALE: 4,
    WEBP_QUALITY: 85,
    /** feed / carousel thumbnail (thumbKey) */
    THUMB_MAX_WIDTH: 480,
    THUMB_QSCALE: 5,
    TIMEOUT_MS: 60_000,
    /** photos (incl. thumbnail backfill) per worker tick */
    BATCH: 20,
  },
  /** failed attempts before a media row becomes processStatus=failed */
  MAX_ATTEMPTS: 3,
  /** nice level for ffmpeg child processes (0 = normal, 19 = lowest) */
  NICE: 10,
  /** keep stderr tail of a failing ffmpeg run (audit log) */
  STDERR_TAIL: 1500,
} as const;
