-- 제주 생활: a sample post made of title + one picture + hashtags (no body text).
-- The picture ships with the app (public/life-news/sample-07-phones.png, see LIFE_NEWS_BUILTIN_IMAGES); it only repeats
-- the public phone numbers of samples 01–03. The operator can edit, hide or delete it like any post.
INSERT INTO "life_news" ("id", "title_ko", "body_ko", "tags_ko", "title_zh", "body_zh", "tags_zh", "image_key", "created_at", "updated_at") VALUES
  ('lifenews_sample_07', '생활 필수 전화번호 한눈에', '', ARRAY['긴급전화','생활'],
   '常用电话一图看懂', '', ARRAY['紧急电话','生活'], 'builtin:sample-07-phones.png',
   '2026-12-13T01:06:00Z', '2026-12-13T01:06:00Z')
ON CONFLICT ("id") DO NOTHING;
