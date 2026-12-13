import { authed, json, readJson } from "@/server/http";
import { translateLifeNews } from "@/server/life-news";

/** POST /api/admin/life-news/translate {titleKo, bodyKo, tagsKo} → Chinese draft (not saved; ADMIN checks it) */
export const POST = authed({ action: "life_news:manage" }, async ({ req, user }) => json(await translateLifeNews(user, await readJson(req))));
