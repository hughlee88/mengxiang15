-- 참고 이미지 (reference image): ADMIN marks a listing photo/video as illustrative; customers see a small
-- "参考图片 / 참고 이미지 / Reference image" tag on it. Existing media are not affected (default false).
ALTER TABLE "media" ADD COLUMN "is_reference" BOOLEAN NOT NULL DEFAULT false;
