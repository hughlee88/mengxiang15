-- AlterTable
ALTER TABLE "listing_i18n" ADD COLUMN     "fields" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "source_changed_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "office_i18n" (
    "id" TEXT NOT NULL,
    "office_id" TEXT NOT NULL,
    "lang" "Lang" NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "addr" TEXT NOT NULL DEFAULT '',
    "broker_name" TEXT NOT NULL DEFAULT '',
    "source" "TranslationSource" NOT NULL DEFAULT 'human',
    "review_status" "ReviewStatus" NOT NULL DEFAULT 'draft',
    "reviewed_by" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "source_changed_at" TIMESTAMP(3),
    "updated_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "office_i18n_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "office_i18n_office_id_lang_key" ON "office_i18n"("office_id", "lang");

-- AddForeignKey
ALTER TABLE "office_i18n" ADD CONSTRAINT "office_i18n_office_id_fkey" FOREIGN KEY ("office_id") REFERENCES "broker_offices"("id") ON DELETE CASCADE ON UPDATE CASCADE;
