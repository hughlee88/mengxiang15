import { ApiError } from "../errors";
import { AUTH } from "../config";
import { rateLimit, type Limit } from "./rate-limit";

export function limitOrThrow(bucket: string, ip: string, limit: Limit = AUTH.LOGIN_RATE_LIMIT) {
  const r = rateLimit(`${bucket}:${ip}`, limit);
  if (!r.ok) throw new ApiError(429, "RATE_LIMITED", "요청이 너무 많습니다. 잠시 후 다시 시도하세요.", { retryAfterSec: r.retryAfterSec });
}
