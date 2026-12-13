-- 제주 생활 소식: one picture per post (owner decision 2026-12-13) — a post can be title + picture + hashtags.
-- Additive: two nullable columns; the visibility check is relaxed (Chinese body OR a picture). No data changes.
ALTER TABLE "life_news" ADD COLUMN "image_key" TEXT, ADD COLUMN "image_web_key" TEXT;
ALTER TABLE "life_news" DROP CONSTRAINT "life_news_visible_zh";
ALTER TABLE "life_news" ADD CONSTRAINT "life_news_visible_zh"
  CHECK ("hidden" OR (char_length("title_zh") > 0 AND (char_length("body_zh") > 0 OR "image_key" IS NOT NULL)));
