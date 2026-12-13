/**
 * 제주 생활 소식 (owner decision 2026-12-13): short posts for Chinese residents of Jeju, written by ADMIN only.
 * A post = title + body (≤ 200 characters) + hashtags, in Korean and Chinese. Customers see /[locale]/life (zh-CN pages
 * show the Chinese version, ko pages the Korean one), newest first, hidden posts excluded. ADMIN can hide (reversible) or
 * delete (the audit row keeps the deleted content). The Chinese version can be filled by the machine translator
 * (src/server/translate) and must be checked by ADMIN before saving — a visible post needs its Chinese title and body.
 */
import { z } from "zod";
import { getDb, type Db, type Role } from "./db";
import { ApiError, forbidden, notFound } from "./errors";
import { writeAudit } from "./audit";
import { can } from "./rbac/permissions";
import { getTranslator } from "./translate";

export const LIFE_NEWS_LIMITS = { title: 60, body: 200, tags: 5, tag: 20 } as const;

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
    bodyKo: text(LIFE_NEWS_LIMITS.body).refine((s) => s.length > 0, "내용을 입력하세요."),
    tagsKo: tags.default([]),
    titleZh: text(LIFE_NEWS_LIMITS.title).default(""),
    bodyZh: text(LIFE_NEWS_LIMITS.body).default(""),
    tagsZh: tags.default([]),
    hidden: z.boolean().default(false),
  })
  .strict()
  .refine((v) => v.hidden || (v.titleZh.length > 0 && v.bodyZh.length > 0), {
    message: "고객에게 보이려면 중국어 제목과 내용이 필요합니다. 중국어를 채우거나 '숨김'으로 저장하세요.",
    path: ["titleZh"],
  });
export type LifeNewsInput = z.input<typeof lifeNewsSchema>;

function assertAdmin(actor: Actor) {
  if (!can(actor.role, "life_news:manage")) throw forbidden();
}

function parse(body: unknown) {
  const r = lifeNewsSchema.safeParse(body);
  if (!r.success) throw new ApiError(400, "VALIDATION", r.error.issues[0]?.message ?? "입력값이 올바르지 않습니다.", r.error.issues);
  return r.data;
}

type Row = Awaited<ReturnType<Db["lifeNews"]["findFirstOrThrow"]>>;
const adminView = (r: Row) => ({
  id: r.id, titleKo: r.titleKo, bodyKo: r.bodyKo, tagsKo: r.tagsKo, titleZh: r.titleZh, bodyZh: r.bodyZh, tagsZh: r.tagsZh,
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
  const v = parse(body);
  const row = await db.$transaction(async (tx) => {
    const r = await tx.lifeNews.create({ data: { ...v, createdBy: actor.id, updatedBy: actor.id } });
    await writeAudit(tx, { actor, action: "life_news.create", targetType: "life_news", targetId: r.id, after: adminView(r), ip });
    return r;
  });
  return adminView(row);
}

export async function updateLifeNews(actor: Actor, id: string, body: unknown, ip?: string, db: Db = getDb()) {
  assertAdmin(actor);
  const v = parse(body);
  const row = await db.$transaction(async (tx) => {
    const before = await tx.lifeNews.findUnique({ where: { id } });
    if (!before) throw notFound("소식을 찾을 수 없습니다.");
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
    if (!hidden && (!before.titleZh || !before.bodyZh)) throw new ApiError(400, "ZH_REQUIRED", "중국어 제목과 내용을 먼저 채워야 고객에게 보일 수 있습니다.");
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
  });
  return { ok: true };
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
    date: r.createdAt.toISOString(),
  }));
}
