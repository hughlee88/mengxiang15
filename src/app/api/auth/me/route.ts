import { getDb } from "@/server/db";
import { json, open } from "@/server/http";
import { selfView } from "@/server/auth/view";

/** GET /api/auth/me — { data: { user: null } } when signed out */
export const GET = open(async ({ user }) => {
  if (!user) return json({ user: null });
  const u = await getDb().user.findUniqueOrThrow({ where: { id: user.id } });
  return json({ user: selfView(u) });
});
