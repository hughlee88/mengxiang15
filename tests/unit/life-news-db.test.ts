/**
 * 제주 생활 소식 (src/server/life-news.ts) — DB: ADMIN only; title / ≤ 200-character body / hashtags; a visible post needs
 * its Chinese version; hide / show / delete with audit rows; customer list in the page language with a hashtag filter;
 * the migration's sample posts; a post with one picture (title + picture + hashtags, body optional) and its storage
 * clean-up. THROWAWAY database only; skipped unless M15_TEST_DATABASE_URL is set.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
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
  let storageDir: string;
  /** 1×1 PNG */
  const PNG = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
  const form = (buf: Uint8Array<ArrayBuffer>, name = "a.png", type = "image/png") => {
    const f = new FormData();
    f.append("file", new File([buf], name, { type }));
    return f;
  };
  const post = { titleKo: "시험 소식", bodyKo: "가".repeat(200), tagsKo: "#시험, 생활", titleZh: "测试", bodyZh: "内容", tagsZh: ["测试"] };

  beforeAll(async () => {
    storageDir = await mkdtemp(path.join(os.tmpdir(), "m15-life-storage-"));
    process.env.STORAGE_DIR = storageDir;
    db = (await import("@/server/db")).getDb();
    L = await import("@/server/life-news");
    const a = await db.user.findFirstOrThrow({ where: { email: "admin@m15.local" } });
    const b = await db.user.findFirstOrThrow({ where: { email: "broker1@m15.local" } });
    admin = { id: a.id, role: "ADMIN" };
    broker = { id: b.id, role: "BROKER" };
  });
  afterAll(async () => {
    setTranslator(null);
    await rm(storageDir, { recursive: true, force: true });
  });

  it("migration samples are visible in both languages, newest first", async () => {
    const zh = await L.listLifeNewsPublic("zh-CN");
    const samples = zh.filter((x) => x.id.startsWith("lifenews_sample_"));
    expect(samples.map((x) => x.id)).toEqual(["lifenews_sample_07", "lifenews_sample_01", "lifenews_sample_02", "lifenews_sample_03", "lifenews_sample_04", "lifenews_sample_05", "lifenews_sample_06"]);
    expect(samples.every((x) => x.title && (x.body || x.imageUrl) && x.tags.length > 0 && [...x.body].length <= 200)).toBe(true);
    // sample 07: title + picture + hashtags only; its picture ships with the app (public/life-news/)
    const s7 = samples[0];
    expect(s7.body).toBe("");
    expect(s7.imageUrl).toMatch(/^\/api\/public\/life-news\/lifenews_sample_07\/image\?v=/);
    const o = await L.lifeNewsImageObject("lifenews_sample_07", { publicOnly: true });
    expect(o.builtin).toBe("/life-news/sample-07-phones.png");
    // sample 06 keeps its text and gains a picture
    expect(samples.find((x) => x.id === "lifenews_sample_06")?.imageUrl).toMatch(/^\/api\/public\/life-news\/lifenews_sample_06\/image\?v=/);
    expect((await L.lifeNewsImageObject("lifenews_sample_06", { publicOnly: true })).builtin).toBe("/life-news/sample-06-cleanhouse.png");
    const { existsSync } = await import("node:fs");
    expect(Object.values(L.LIFE_NEWS_BUILTIN_IMAGES).every((f) => existsSync(path.join(process.cwd(), "public", f)))).toBe(true);
    const ko = await L.listLifeNewsPublic("ko", { tag: "체류" });
    expect(ko.map((x) => x.id).sort()).toEqual(["lifenews_sample_02", "lifenews_sample_04"]);
  });

  it("ADMIN only; body ≤ 200 characters; tags cleaned; a visible post needs Chinese", async () => {
    expect(await code(L.createLifeNews(broker, post))).toBe("FORBIDDEN");
    expect(await code(L.createLifeNews(admin, { ...post, bodyKo: "가".repeat(201) }))).toBe("VALIDATION");
    expect(await code(L.createLifeNews(admin, { ...post, tagsKo: "a b c d e f" }))).toBe("VALIDATION");
    expect(await code(L.createLifeNews(admin, { ...post, titleZh: "", bodyZh: "" }))).toBe("ZH_REQUIRED");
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

  it("title + one picture + hashtags (no body): saved hidden, picture uploaded, then shown; customers get it while visible", async () => {
    const { getStorage } = await import("@/server/storage");
    const imgOnly = { titleKo: "그림 소식", tagsKo: "#그림", titleZh: "图片消息", tagsZh: ["图片"] };
    // no body and no picture → refused; "picture follows" only while hidden
    expect(await code(L.createLifeNews(admin, imgOnly))).toBe("VALIDATION");
    expect(await code(L.createLifeNews(admin, { ...imgOnly, withImage: true }))).toBe("VALIDATION");
    const p = await L.createLifeNews(admin, { ...imgOnly, hidden: true, withImage: true });
    expect(p.imageUrl).toBeNull();
    expect(await code(L.setLifeNewsHidden(admin, p.id, false))).toBe("ZH_REQUIRED");
    expect(await code(L.uploadLifeNewsImage(broker, p.id, form(PNG)))).toBe("FORBIDDEN");
    expect(await code(L.uploadLifeNewsImage(admin, p.id, form(new TextEncoder().encode("not a picture"), "a.txt", "text/plain")))).toBe("UNSUPPORTED_TYPE");
    const up = await L.uploadLifeNewsImage(admin, p.id, form(PNG));
    expect(up.imageUrl).toMatch(new RegExp(`^/api/admin/life-news/${p.id}/image\\?v=`));
    const shown = await L.setLifeNewsHidden(admin, p.id, false);
    expect(shown.hidden).toBe(false);
    const pub = (await L.listLifeNewsPublic("zh-CN", { tag: "图片" })).find((x) => x.id === p.id);
    expect(pub?.body).toBe("");
    expect(pub?.imageUrl).toMatch(new RegExp(`^/api/public/life-news/${p.id}/image\\?v=`));
    const obj = await L.lifeNewsImageObject(p.id, { publicOnly: true });
    expect(obj.mime).toMatch(/^image\/(png|jpeg)$/);
    expect(await getStorage().get(obj.key)).not.toBeNull();
    // editing the texts keeps working with no body while the picture is there
    expect((await L.updateLifeNews(admin, p.id, { ...imgOnly, titleKo: "그림 소식 2" })).titleKo).toBe("그림 소식 2");
    // the only content of a visible post cannot be removed
    expect(await code(L.deleteLifeNewsImage(admin, p.id))).toBe("IMAGE_REQUIRED");
    // a replaced picture removes the old files
    const row1 = await db.lifeNews.findUniqueOrThrow({ where: { id: p.id } });
    await L.uploadLifeNewsImage(admin, p.id, form(PNG));
    expect(await getStorage().get(row1.imageKey!)).toBeNull();
    // hidden → customers cannot fetch the picture; the staff copy still works
    await L.setLifeNewsHidden(admin, p.id, true);
    expect(await code(L.lifeNewsImageObject(p.id, { publicOnly: true }))).toBe("NOT_FOUND");
    expect((await L.lifeNewsImageObject(p.id, { publicOnly: false })).key).toContain(`life-news/${p.id}/`);
    expect(await db.auditLog.count({ where: { targetId: p.id, action: "life_news.image" } })).toBe(2);
    // delete removes the row and the files
    const row2 = await db.lifeNews.findUniqueOrThrow({ where: { id: p.id } });
    await L.deleteLifeNews(admin, p.id);
    expect(await getStorage().get(row2.imageKey!)).toBeNull();
    if (row2.imageWebKey) expect(await getStorage().get(row2.imageWebKey)).toBeNull();
  });

  it("a picture on a post with a body can be removed (audited); the database refuses a visible post with neither", async () => {
    const p = await L.createLifeNews(admin, post);
    await L.uploadLifeNewsImage(admin, p.id, form(PNG));
    const r = await L.deleteLifeNewsImage(admin, p.id);
    expect(r.imageUrl).toBeNull();
    expect(await db.auditLog.count({ where: { targetId: p.id, action: "life_news.image.delete" } })).toBe(1);
    await expect(db.lifeNews.create({ data: { titleKo: "x", bodyKo: "", titleZh: "x", bodyZh: "", hidden: false } })).rejects.toThrow();
    await L.deleteLifeNews(admin, p.id);
  });
});
