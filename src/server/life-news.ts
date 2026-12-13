/**
 * 제주 생활 소식 (owner decision 2026-12-13): short posts for Chinese residents of Jeju, written by ADMIN only.
 * A post = title + body (≤ 200 characters) + hashtags, in Korean and Chinese, plus optionally ONE picture — title +
 * picture + hashtags is a complete post (owner 2026-12-13: an image explains things more easily); one picture for both
 * languages. Customers see /[locale]/life (zh-CN pages
 * show the Chinese version, ko pages the Korean one), newest first, hidden posts excluded. ADMIN can hide (reversible) or
 * delete (the audit row keeps the deleted content). The Chinese version can be filled by the machine translator
 * (src/server/translate) and must be checked by ADMIN before saving — a visible post needs its Chinese title and (its
 * Chinese body or a picture). Pictures: JPG/PNG/WebP ≤ UPLOAD.PHOTO_MAX_BYTES; customers get a re-encoded copy ≤ 1280 px
 * wide without metadata (src/server/media/thumb.ts), the stored original has JPEG metadata (EXIF / GPS) stripped.
 */
import { z } from "zod";
import { getDb, type Db, type Role } from "./db";
import { ApiError, forbidden, notFound } from "./errors";
import { writeAudit } from "./audit";
import { can } from "./rbac/permissions";
import { getTranslator } from "./translate";
import { randomBytes } from "node:crypto";
import { UPLOAD } from "./config";
import { getStorage } from "./storage";
import { sniff } from "./media/sniff";
import { makePhotoThumb } from "./media/thumb";
import { stripJpegMetadata } from "./media/exif";

export const LIFE_NEWS_LIMITS = { title: 60, body: 200, tags: 5, tag: 20, imageWidth: 1280 } as const;

type Actor = { id: string; role: Role };

const chars = (s: string) => [...s].length;
const text = (max: number) => z.string().trim().refine((s) => chars(s) <= max, `${max}자 이내로 입력하세요.`);
/** "#제주, 생활" / ["#제주", "생활"] → ["제주", "생활"] (no '#', no spaces, de-duplicated) */
const tags = z
  .union([z.string(), z.array(z.string())])
  .transform((v) => (Array.isArray(v) ? v : v.split(/[\s,，、#]+/)))
  .transform((a) => [...new Set(a.map((t) => t.replace(/^#+/, "").trim()).filter(Boolean))])
  .refine((a) => a.length <= LIFE_NEWS_LIMITS.tags, `해시태그는 ${LIFE_NEWS_LIMITS.tags}개까지입니다.`)
  .refine((a) => a.every((t) => chars(t) <= LIFE_NEWS_LIMITS.tag && !/\s/.test(t)), `해시태그 하나는 ${LIFE_NEWS_LIMITS.tag}자 이내, 띄어쓰기 없이 입력하세요.`);

export const lifeNewsSchema = z
  .object({
    titleKo: text(LIFE_NEWS_LIMITS.title).refine((s) => s.length > 0, "제목을 입력하세요."),
    /** optional when the post has a picture */
    bodyKo: text(LIFE_NEWS_LIMITS.body).default(""),
    tagsKo: tags.default([]),
    titleZh: text(LIFE_NEWS_LIMITS.title).default(""),
    bodyZh: text(LIFE_NEWS_LIMITS.body).default(""),
    tagsZh: tags.default([]),
    hidden: z.boolean().default(false),
    /** the editor uploads a picture right after this save (saved hidden first, shown once the picture is in) */
    withImage: z.boolean().optional(),
  })
  .strict();
export type LifeNewsInput = z.input<typeof lifeNewsSchema>;

function assertAdmin(actor: Actor) {
  if (!can(actor.role, "life_news:manage")) throw forbidden();
}

/** hasImage: the post already has a picture (update) */
function parse(body: unknown, hasImage: boolean) {
  const r = lifeNewsSchema.safeParse(body);
  if (!r.success) throw new ApiError(400, "VALIDATION", r.error.issues[0]?.message ?? "입력값이 올바르지 않습니다.", r.error.issues);
  const { withImage, ...v } = r.data;
  if (withImage && !v.hidden) throw new ApiError(400, "VALIDATION", "그림을 함께 올릴 때는 먼저 숨김으로 저장한 뒤 그림을 올립니다.");
  hasImage ||= !!withImage;
  if (!hasImage && !v.bodyKo) throw new ApiError(400, "VALIDATION", "내용을 입력하거나 그림을 올리세요.");
  if (!v.hidden) assertShowable(v, hasImage);
  return v;
}

/** a visible post needs its Chinese title and (Chinese body or a picture) */
function assertShowable(v: { titleZh: string; bodyZh: string }, hasImage: boolean) {
  if (!v.titleZh || (!v.bodyZh && !hasImage))
    throw new ApiError(400, "ZH_REQUIRED", hasImage ? "고객에게 보이려면 중국어 제목이 필요합니다. 채우거나 '숨김'으로 저장하세요." : "고객에게 보이려면 중국어 제목과 내용(또는 그림)이 필요합니다. 채우거나 '숨김'으로 저장하세요.");
}

type Row = Awaited<ReturnType<Db["lifeNews"]["findFirstOrThrow"]>>;
const adminView = (r: Row) => ({
  id: r.id, titleKo: r.titleKo, bodyKo: r.bodyKo, tagsKo: r.tagsKo, titleZh: r.titleZh, bodyZh: r.bodyZh, tagsZh: r.tagsZh,
  imageUrl: r.imageKey ? `/api/admin/life-news/${r.id}/image?v=${encodeURIComponent(r.imageKey.slice(-12))}` : null,
  hidden: r.hidden, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
});
export type LifeNewsAdminItem = ReturnType<typeof adminView>;

export async function listLifeNewsAdmin(actor: Actor, db: Db = getDb()) {
  assertAdmin(actor);
  const rows = await db.lifeNews.findMany({ orderBy: { createdAt: "desc" }, take: 500 });
  return { items: rows.map(adminView) };
}

export async function createLifeNews(actor: Actor, body: unknown, ip?: string, db: Db = getDb()) {
  assertAdmin(actor);
  const v = parse(body, false);
  const row = await db.$transaction(async (tx) => {
    const r = await tx.lifeNews.create({ data: { ...v, createdBy: actor.id, updatedBy: actor.id } });
    await writeAudit(tx, { actor, action: "life_news.create", targetType: "life_news", targetId: r.id, after: adminView(r), ip });
    return r;
  });
  return adminView(row);
}

export async function updateLifeNews(actor: Actor, id: string, body: unknown, ip?: string, db: Db = getDb()) {
  assertAdmin(actor);
  const row = await db.$transaction(async (tx) => {
    const before = await tx.lifeNews.findUnique({ where: { id } });
    if (!before) throw notFound("소식을 찾을 수 없습니다.");
    const v = parse(body, !!before.imageKey);
    const r = await tx.lifeNews.update({ where: { id }, data: { ...v, updatedBy: actor.id } });
    await writeAudit(tx, { actor, action: "life_news.update", targetType: "life_news", targetId: id, before: adminView(before), after: adminView(r), ip });
    return r;
  });
  return adminView(row);
}

/** 숨기기 / 다시 보이기 — showing needs the Chinese title and body */
export async function setLifeNewsHidden(actor: Actor, id: string, hidden: boolean, ip?: string, db: Db = getDb()) {
  assertAdmin(actor);
  const row = await db.$transaction(async (tx) => {
    const before = await tx.lifeNews.findUnique({ where: { id } });
    if (!before) throw notFound("소식을 찾을 수 없습니다.");
    if (!hidden) assertShowable(before, !!before.imageKey);
    if (before.hidden === hidden) return before;
    const r = await tx.lifeNews.update({ where: { id }, data: { hidden, updatedBy: actor.id } });
    await writeAudit(tx, { actor, action: hidden ? "life_news.hide" : "life_news.show", targetType: "life_news", targetId: id, ip });
    return r;
  });
  return adminView(row);
}

/** 삭제 — the audit row keeps the deleted content */
export async function deleteLifeNews(actor: Actor, id: string, ip?: string, db: Db = getDb()) {
  assertAdmin(actor);
  await db.$transaction(async (tx) => {
    const before = await tx.lifeNews.findUnique({ where: { id } });
    if (!before) throw notFound("소식을 찾을 수 없습니다.");
    await tx.lifeNews.delete({ where: { id } });
    await writeAudit(tx, { actor, action: "life_news.delete", targetType: "life_news", targetId: id, before: adminView(before), ip });
    return before;
  }).then((before) => removeObjects(before.imageKey, before.imageWebKey));
  return { ok: true };
}

/**
 * Pictures that ship with the app (public/life-news/, committed): the migration's sample posts point at them with
 * image_key "builtin:<file>". Only this list is served — never a path taken from the database.
 */
export const LIFE_NEWS_BUILTIN_IMAGES: Record<string, string> = {
  "builtin:sample-07-phones.png": "/life-news/sample-07-phones.png",
  "builtin:sample-06-cleanhouse.png": "/life-news/sample-06-cleanhouse.png",
};
const isBuiltin = (k: string) => k.startsWith("builtin:");

async function removeObjects(...keys: (string | null)[]) {
  const st = getStorage();
  for (const k of keys) if (k && !isBuiltin(k)) await st.delete(k).catch(() => {});
}

/** PUT /api/admin/life-news/:id/image (multipart `file`, JPG/PNG/WebP) — adds or replaces the picture */
export async function uploadLifeNewsImage(actor: Actor, id: string, form: FormData, ip?: string, db: Db = getDb()) {
  assertAdmin(actor);
  const before = await db.lifeNews.findUnique({ where: { id } });
  if (!before) throw notFound("소식을 찾을 수 없습니다.");
  const file = form.get("file");
  if (!(file instanceof File)) throw new ApiError(400, "FILE_REQUIRED", "그림 파일을 선택하세요.");
  if (file.size > UPLOAD.PHOTO_MAX_BYTES) throw new ApiError(413, "FILE_TOO_LARGE", `그림은 ${Math.floor(UPLOAD.PHOTO_MAX_BYTES / 1024 / 1024)}MB 이하만 올릴 수 있습니다.`);
  let buf = new Uint8Array(await file.arrayBuffer());
  const sn = sniff(buf);
  if (!sn || sn.kind !== "photo") throw new ApiError(415, "UNSUPPORTED_TYPE", "그림은 JPG·PNG·WebP 파일만 올릴 수 있습니다.");
  if (sn.ext === "jpg") {
    const clean = stripJpegMetadata(buf);
    if (!clean) throw new ApiError(415, "UNSUPPORTED_TYPE", "JPG 파일을 읽을 수 없습니다. 다른 파일로 올려 주세요.");
    buf = new Uint8Array(clean);
  }
  const storage = getStorage();
  const tag = randomBytes(6).toString("hex");
  const key = `life-news/${id}/img-${tag}.${sn.ext}`;
  await storage.put(key, buf, sn.mime);
  const web = await makePhotoThumb(buf, sn.ext, LIFE_NEWS_LIMITS.imageWidth);
  const webKey = web ? `life-news/${id}/web-${tag}.jpg` : null;
  if (web && webKey) await storage.put(webKey, web, "image/jpeg");
  let row: Row;
  try {
    row = await db.$transaction(async (tx) => {
      const r = await tx.lifeNews.update({ where: { id }, data: { imageKey: key, imageWebKey: webKey, updatedBy: actor.id } });
      await writeAudit(tx, { actor, action: "life_news.image", targetType: "life_news", targetId: id, before: { imageKey: before.imageKey }, after: { imageKey: key, imageWebKey: webKey, bytes: buf.byteLength }, ip });
      return r;
    });
  } catch (e) {
    await removeObjects(key, webKey);
    throw e;
  }
  await removeObjects(before.imageKey, before.imageWebKey);
  return adminView(row);
}

/** DELETE /api/admin/life-news/:id/image — a visible post without a Chinese body keeps its picture */
export async function deleteLifeNewsImage(actor: Actor, id: string, ip?: string, db: Db = getDb()) {
  assertAdmin(actor);
  const before = await db.lifeNews.findUnique({ where: { id } });
  if (!before) throw notFound("소식을 찾을 수 없습니다.");
  if (!before.imageKey) return adminView(before);
  if (!before.hidden && !before.bodyZh) throw new ApiError(409, "IMAGE_REQUIRED", "내용 없이 그림만 있는 공개 소식입니다. 먼저 숨기거나 내용을 채운 뒤 그림을 지우세요.");
  if (!before.bodyKo) throw new ApiError(409, "IMAGE_REQUIRED", "한국어 내용이 없어 그림을 지울 수 없습니다. 먼저 내용을 채우세요.");
  const row = await db.$transaction(async (tx) => {
    const r = await tx.lifeNews.update({ where: { id }, data: { imageKey: null, imageWebKey: null, updatedBy: actor.id } });
    await writeAudit(tx, { actor, action: "life_news.image.delete", targetType: "life_news", targetId: id, before: { imageKey: before.imageKey }, ip });
    return r;
  });
  await removeObjects(before.imageKey, before.imageWebKey);
  return adminView(row);
}

/** storage key + mime of a post picture — public: visible posts only, the customer copy preferred */
export async function lifeNewsImageObject(id: string, opts: { publicOnly: boolean }, db: Db = getDb()) {
  const r = await db.lifeNews.findUnique({ where: { id }, select: { hidden: true, imageKey: true, imageWebKey: true } });
  if (!r?.imageKey || (opts.publicOnly && r.hidden)) throw notFound();
  const key = opts.publicOnly && r.imageWebKey ? r.imageWebKey : r.imageKey;
  if (isBuiltin(key)) {
    const file = LIFE_NEWS_BUILTIN_IMAGES[key];
    if (!file) throw notFound();
    return { key, builtin: file, mime: "image/png" };
  }
  const ext = key.split(".").pop();
  return { key, builtin: null, mime: ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg" };
}

/** 중국어 자동 번역 (draft — ADMIN checks it before saving) */
export async function translateLifeNews(actor: Actor, body: unknown) {
  assertAdmin(actor);
  const b = z.object({ titleKo: z.string().max(200), bodyKo: z.string().max(1000), tagsKo: z.array(z.string().max(40)).max(10).default([]) }).parse(body);
  const t = getTranslator();
  if (!t.available) throw new ApiError(503, "TRANSLATOR_UNAVAILABLE", "자동 번역이 설정되어 있지 않습니다. 중국어를 직접 입력하세요.");
  const out = await t.translate({ texts: [b.titleKo, b.bodyKo, ...b.tagsKo], from: "ko", to: "zh-CN" });
  return { titleZh: out[0] ?? "", bodyZh: out[1] ?? "", tagsZh: out.slice(2).map((x) => x.replace(/^#+/, "").replace(/\s+/g, "")).filter(Boolean) };
}

/** customer list (/[locale]/life): visible posts newest first, in the page language; optional hashtag filter */
export async function listLifeNewsPublic(lang: "zh-CN" | "ko", opts: { tag?: string | null; take?: number } = {}, db: Db = getDb()) {
  const zh = lang === "zh-CN";
  const tag = opts.tag?.replace(/^#+/, "").trim() || null;
  const rows = await db.lifeNews.findMany({
    where: { hidden: false, ...(tag ? (zh ? { tagsZh: { has: tag } } : { tagsKo: { has: tag } }) : {}) },
    orderBy: { createdAt: "desc" },
    take: Math.min(Math.max(opts.take ?? 50, 1), 100),
  });
  return rows.map((r) => ({
    id: r.id,
    title: zh ? r.titleZh : r.titleKo,
    body: zh ? r.bodyZh : r.bodyKo,
    tags: zh ? r.tagsZh : r.tagsKo,
    /** cache-busting suffix: a replaced picture gets a new URL */
    imageUrl: r.imageKey ? `/api/public/life-news/${r.id}/image?v=${encodeURIComponent((r.imageWebKey ?? r.imageKey).slice(-12))}` : null,
    date: r.createdAt.toISOString(),
  }));
}
