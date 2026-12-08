import { authed, json, readJson } from "@/server/http";
import { limitOrThrow } from "@/server/auth/guard";
import { changeOwnPassword } from "@/server/auth/service";
import { setSessionCookie } from "@/server/auth/session";
import { selfView } from "@/server/auth/view";

/**
 * POST /api/auth/password {currentPassword, newPassword} — staff: change own password.
 * Allowed while user.mustChangePassword (first login after an ADMIN set the password); clears the flag.
 * All sessions of the user are revoked and a fresh one is set on this response (other devices are logged out).
 */
export const POST = authed({ allowPendingPasswordChange: true }, async ({ req, ip, ua, user }) => {
  limitOrThrow("pwchange", ip);
  const r = await changeOwnPassword(user, await readJson(req), ip, ua);
  const res = json({ user: selfView(r.user), expiresAt: r.expiresAt.toISOString() });
  setSessionCookie(res, r.token, r.expiresAt);
  return res;
});
