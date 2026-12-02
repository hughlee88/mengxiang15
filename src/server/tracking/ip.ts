import { createHmac } from "node:crypto";

/**
 * HMAC-SHA256(IP_HASH_SECRET, ip) — raw IPs of customers are never stored. Returns null when the secret is not
 * configured (or still the placeholder), so nothing linkable is written in that case.
 */
export function hashIp(ip: string | null | undefined): string | null {
  const secret = process.env.IP_HASH_SECRET;
  if (!ip || ip === "unknown" || !secret || secret === "CHANGE_ME") return null;
  return createHmac("sha256", secret).update(ip).digest("hex").slice(0, 32);
}
