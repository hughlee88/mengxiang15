import { z } from "zod";
import { AUTH, COOKIES } from "@/server/config";
import { json, open, readJson } from "@/server/http";
import { limitOrThrow } from "@/server/auth/guard";
import { registerCustomer } from "@/server/auth/service";
import { setSessionCookie } from "@/server/auth/session";
import { selfView } from "@/server/auth/view";
import { linkVisitorToUserSafe } from "@/server/tracking/scan";

const schema = z
  .object({
    wechatId: z.string().trim().min(3).max(40),
    nickname: z.string().trim().min(1).max(30),
    pin: z.string().max(12),
    phone: z.string().trim().max(30).regex(/^[0-9+\-\s()]*$/).optional().nullable(),
  })
  .strict();

/** POST /api/auth/customer/register — no real-name verification; logs the customer in on success */
export const POST = open(async ({ req, ip, ua }) => {
  limitOrThrow("register", ip, AUTH.REGISTER_RATE_LIMIT);
  const input = schema.parse(await readJson(req));
  const { user, token, expiresAt } = await registerCustomer(input, ip, ua);
  const res = json({ user: selfView(user), expiresAt: expiresAt.toISOString() }, { status: 201 });
  setSessionCookie(res, token, expiresAt);
  // this browser's QR scans now belong to the customer (attribution across devices); guest inquiries from this same
  // browser with the same WeChat ID are linked to the account (before responding, so 我的 shows them right away)
  const vid = req.cookies.get(COOKIES.visitor)?.value;
  await linkVisitorToUserSafe(vid, user.id, user.wechatId);
  return res;
});
