/**
 * 제주 생활 소식 (src/server/life-news.ts) — DB: ADMIN only; title / ≤ 200-character body / hashtags; a visible post needs
 * its Chinese version; hide / show / delete with audit rows; customer list in the page language with a hashtag filter;
 * the migration's sample posts. THROWAWAY database only; skipped unless M15_TEST_DATABASE_URL is set.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApiError } from "@/server/errors";
import { setTranslator, DevTranslator } from "@/server/translate";

const URL = process.env.M15_TEST_DATABASE_URL;
const d = URL ? describe : describe.skip;
if (URL) process.env.DATABASE_URL = URL;

async function code(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    if (e instanceof ApiError) return e.code;
    throw e;
  }
}

d("제주 생활 소식 (DB)", () => {
  let db: Awaited<ReturnType<typeof import("@/server/db")["getDb"]>>;
  let L: typeof import("@/server/life-news");
  let admin: { id: string; role: "ADMIN" }, broker: { id: string; role: "BROKER" };
  const post = { titleKo: "시험 소식", bodyKo: "가".repeat(200), tagsKo: "#시험, 생활", titleZh: "测试", bodyZh: "内容", tagsZh: ["测试"] };

  beforeAll(async () => {
    db = (await import("@/server/db")).getDb();
    L = await import("@/server/life-news");
    const a = await db.user.findFirstOrThrow({ where: { email: "admin@m15.local" } });
    const b = await db.user.findFirstOrThrow({ where: { email: "broker1@m15.local" } });
    admin = { id: a.id, role: "ADMIN" };
    broker = { id: b.id, role: "BROKER" };
  });
  afterAll(() => setTranslator(null));

  it("migration samples are visible in both languages, newest first", async () => {
    const zh = await L.listLifeNewsPublic("zh-CN");
    const samples = zh.filter((x) => x.id.startsWith("lifenews_sample_"));
    expect(samples.map((x) => x.id)).toEqual(["lifenews_sample_01", "lifenews_sample_02", "lifenews_sample_03", "lifenews_sample_04", "lifenews_sample_05", "lifenews_sample_06"]);
    expect(samples.every((x) => x.title && x.body && x.tags.length > 0 && [...x.body].length <= 200)).toBe(true);
    const ko = await L.listLifeNewsPublic("ko", { tag: "체류" });
    expect(ko.map((x) => x.id).sort()).toEqual(["lifenews_sample_02", "lifenews_sample_04"]);
  });

  it("ADMIN only; body ≤ 200 characters; tags cleaned; a visible post needs Chinese", async () => {
    expect(await code(L.createLifeNews(broker, post))).toBe("FORBIDDEN");
    expect(await code(L.createLifeNews(admin, { ...post, bodyKo: "가".repeat(201) }))).toBe("VALIDATION");
    expect(await code(L.createLifeNews(admin, { ...post, tagsKo: "a b c d e f" }))).toBe("VALIDATION");
    expect(await code(L.createLifeNews(admin, { ...post, titleZh: "", bodyZh: "" }))).toBe("VALIDATION");
    const draft = await L.createLifeNews(admin, { ...post, titleZh: "", bodyZh: "", hidden: true });
    expect(draft.hidden).toBe(true);
    expect(await code(L.setLifeNewsHidden(admin, draft.id, false))).toBe("ZH_REQUIRED");
    const p = await L.createLifeNews(admin, post);
    expect(p.tagsKo).toEqual(["시험", "생활"]);
    expect((await L.listLifeNewsPublic("zh-CN", { tag: "测试" })).map((x) => x.id)).toEqual([p.id]);
    expect(await db.auditLog.count({ where: { action: "life_news.create", targetId: p.id } })).toBe(1);
  });

  it("hide / show / edit / delete (audited); hidden posts are not shown to customers", async () => {
    const p = await L.createLifeNews(admin, { ...post, tagsZh: ["숨김시험"] });
    await L.setLifeNewsHidden(admin, p.id, true);
    expect((await L.listLifeNewsPublic("zh-CN")).some((x) => x.id === p.id)).toBe(false);
    await L.setLifeNewsHidden(admin, p.id, false);
    expect((await L.listLifeNewsPublic("zh-CN")).some((x) => x.id === p.id)).toBe(true);
    const u = await L.updateLifeNews(admin, p.id, { ...post, titleKo: "고친 제목" });
    expect(u.titleKo).toBe("고친 제목");
    expect(await code(L.deleteLifeNews(broker, p.id))).toBe("FORBIDDEN");
    await L.deleteLifeNews(admin, p.id);
    expect(await db.lifeNews.findUnique({ where: { id: p.id } })).toBeNull();
    const del = await db.auditLog.findFirstOrThrow({ where: { action: "life_news.delete", targetId: p.id } });
    expect((del.before as { titleKo: string }).titleKo).toBe("고친 제목");
    expect(await db.auditLog.count({ where: { targetId: p.id, action: { in: ["life_news.hide", "life_news.show", "life_news.update"] } } })).toBe(3);
    expect(await code(L.deleteLifeNews(admin, p.id))).toBe("NOT_FOUND");
  });

  it("the database refuses a visible post without Chinese and a body over 200 characters", async () => {
    await expect(db.lifeNews.create({ data: { titleKo: "x", bodyKo: "y", hidden: false } })).rejects.toThrow();
    await expect(db.lifeNews.create({ data: { titleKo: "x", bodyKo: "가".repeat(201), hidden: true } })).rejects.toThrow();
  });

  it("machine translation fills a Chinese draft (not saved)", async () => {
    setTranslator(new DevTranslator());
    const r = await L.translateLifeNews(admin, { titleKo: "제목", bodyKo: "내용", tagsKo: ["생활"] });
    expect(r.titleZh).toContain("제목");
    expect(r.tagsZh).toHaveLength(1);
    expect(await code(L.translateLifeNews(broker, { titleKo: "a", bodyKo: "b" }))).toBe("FORBIDDEN");
  });
});
