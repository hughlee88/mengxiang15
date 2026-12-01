-- Auto-translation drafts (HANDOFF 2.8): job queue + "machine suggestion" kept next to human / reviewed rows.

-- CreateEnum
CREATE TYPE "TranslationTargetType" AS ENUM ('listing', 'office');
CREATE TYPE "TranslationJobStatus" AS ENUM ('pending', 'done', 'failed');

-- AlterTable
ALTER TABLE "listing_i18n" ADD COLUMN "machine_suggestion" JSONB;
ALTER TABLE "office_i18n" ADD COLUMN "machine_suggestion" JSONB;

-- CreateTable
CREATE TABLE "translation_jobs" (
    "id" TEXT NOT NULL,
    "target_type" "TranslationTargetType" NOT NULL,
    "target_id" TEXT NOT NULL,
    "lang" "Lang" NOT NULL,
    "status" "TranslationJobStatus" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "locked_at" TIMESTAMP(3),
    "provider" TEXT,
    "done_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "translation_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "translation_jobs_status_created_at_idx" ON "translation_jobs"("status", "created_at");
CREATE INDEX "translation_jobs_target_type_target_id_lang_status_idx" ON "translation_jobs"("target_type", "target_id", "lang", "status");

-- machine translation targets are zh-CN / en only (ko is the original)
ALTER TABLE "translation_jobs" ADD CONSTRAINT "translation_jobs_values_chk" CHECK ("attempts" >= 0 AND "lang" <> 'ko');

UPDATE "feature_flags" SET "description" = '자동 번역 초안 (한국어 저장 시 중·영 기계번역 → 초안, 통역원 검수 후 공개)', "updated_at" = NOW()
WHERE "key" = 'autoTranslate';
