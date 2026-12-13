-- 제주 생활 sample 06 (클린하우스 분리배출) gains a picture that ships with the app
-- (public/life-news/sample-06-cleanhouse.png, see LIFE_NEWS_BUILTIN_IMAGES). Its text stays. No days or times in the
-- picture (they differ by area) — only the Korean bin labels with Chinese explanations.
-- Only while the operator has not deleted the post or given it a picture of their own.
UPDATE "life_news" SET "image_key" = 'builtin:sample-06-cleanhouse.png'
WHERE "id" = 'lifenews_sample_06' AND "image_key" IS NULL;
