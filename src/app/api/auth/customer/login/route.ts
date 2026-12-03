import { z } from "zod";
import { json, open, readJson } from "@/server/http";
import { limitOrThrow } from "@/server/auth/guard";
import { loginCustomer } from "@/server/auth/service";
import { setSessionCookie } from "@/server/auth/session";
import { selfView } from "@/server/auth/view";
import { COOKIES } from "@/server/config";
import { linkVisitorToUserSafe } from "@/server/tracking/scan";

const schema = z.object({ wechatId: z.string().trim().min(1).max(60), pin: z.string().min(1).max(12) }).strict();

/** POST /api/auth/customer/login — customer (wechatId + PIN) */
export const POST = open(async ({ req, ip, ua }) => {
  limitOrThrow("clogin", ip);
  const { wechatId, pin } = schema.parse(await readJson(req));
  const { user, token, expiresAt } = await loginCustomer(wechatId, pin, ip, ua);
  const res = json({ user: selfView(user), expiresAt: expiresAt.toISOString() });
  setSessionCookie(res, token, expiresAt);
  // this browser's QR scans now belong to the customer (attribution across devices); guest inquiries from this same
  // browser with the same WeChat ID are linked to the account (before responding, so 我的 shows them right away)
  const vid = req.cookies.get(COOKIES.visitor)?.value;
  await linkVisitorToUserSafe(vid, user.id, user.wechatId);
  return res;
});
