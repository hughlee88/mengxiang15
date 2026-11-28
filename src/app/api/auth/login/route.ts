import { z } from "zod";
import { json, open, readJson } from "@/server/http";
import { limitOrThrow } from "@/server/auth/guard";
import { loginStaff } from "@/server/auth/service";
import { setSessionCookie } from "@/server/auth/session";
import { selfView } from "@/server/auth/view";

const schema = z.object({ email: z.string().trim().email().max(200), password: z.string().min(1).max(200) }).strict();

/** POST /api/auth/login — staff (email + password) */
export const POST = open(async ({ req, ip, ua }) => {
  limitOrThrow("login", ip);
  const { email, password } = schema.parse(await readJson(req));
  const { user, token, expiresAt } = await loginStaff(email, password, ip, ua);
  const res = json({ user: selfView(user), expiresAt: expiresAt.toISOString() });
  setSessionCookie(res, token, expiresAt);
  return res;
});
