import { authed, json, readJson } from "@/server/http";
import { limitOrThrow } from "@/server/auth/guard";
import { changeOwnPin } from "@/server/auth/service";
import { setSessionCookie } from "@/server/auth/session";
import { selfView } from "@/server/auth/view";

/**
 * POST /api/auth/customer/pin {currentPin, newPin} — customer: change own PIN (new PIN: exactly 6 digits).
 * Allowed while user.mustChangePin (PIN set before the 6-digit rule); clears the flag.
 * All sessions of the customer are revoked and a fresh one is set on this response (other devices are logged out).
 */
export const POST = authed({ allowPendingPinChange: true }, async ({ req, ip, ua, user }) => {
  limitOrThrow("pinchange", ip);
  const r = await changeOwnPin(user, await readJson(req), ip, ua);
  const res = json({ user: selfView(r.user), expiresAt: r.expiresAt.toISOString() });
  setSessionCookie(res, r.token, r.expiresAt);
  return res;
});
