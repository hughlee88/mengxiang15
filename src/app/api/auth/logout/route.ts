import { json, open } from "@/server/http";
import { clearSessionCookie, destroySession } from "@/server/auth/session";

/** POST /api/auth/logout */
export const POST = open(async ({ req }) => {
  await destroySession(req);
  const res = json({ ok: true });
  clearSessionCookie(res);
  return res;
});
