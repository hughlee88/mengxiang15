import { authed, json, readJson } from "@/server/http";
import { createLifeNews, listLifeNewsAdmin } from "@/server/life-news";

/** GET /api/admin/life-news — 제주 생활 소식, all posts incl. hidden (ADMIN) */
export const GET = authed({ action: "life_news:manage" }, async ({ user }) => json(await listLifeNewsAdmin(user)));

/** POST /api/admin/life-news {titleKo, bodyKo, tagsKo, titleZh, bodyZh, tagsZh, hidden} — new post (ADMIN) */
export const POST = authed({ action: "life_news:manage" }, async ({ req, user, ip }) => json(await createLifeNews(user, await readJson(req), ip), { status: 201 }));
