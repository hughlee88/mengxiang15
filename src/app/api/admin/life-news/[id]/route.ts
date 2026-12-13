import { z } from "zod";
import { authed, json, readJson } from "@/server/http";
import { deleteLifeNews, setLifeNewsHidden, updateLifeNews } from "@/server/life-news";

type P = { id: string };

/** PUT /api/admin/life-news/:id — replace the post (same body as POST) */
export const PUT = authed<P>({ action: "life_news:manage" }, async ({ req, params, user, ip }) => json(await updateLifeNews(user, params.id, await readJson(req), ip)));

/** PATCH /api/admin/life-news/:id {hidden} — 숨기기 / 다시 보이기 */
export const PATCH = authed<P>({ action: "life_news:manage" }, async ({ req, params, user, ip }) => {
  const b = z.object({ hidden: z.boolean() }).strict().parse(await readJson(req));
  return json(await setLifeNewsHidden(user, params.id, b.hidden, ip));
});

/** DELETE /api/admin/life-news/:id — 삭제 (audit keeps the content) */
export const DELETE = authed<P>({ action: "life_news:manage" }, async ({ params, user, ip }) => json(await deleteLifeNews(user, params.id, ip)));
