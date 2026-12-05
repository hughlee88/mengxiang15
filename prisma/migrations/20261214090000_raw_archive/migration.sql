-- 원본 보관 (/admin/archive): raw originals of listings are exported to the operator's PC as a ZIP and then removed from
-- storage (raw_assets.status = archived). Processed customer media (media rows) stay on the server.
-- 'archived' is not used in this migration (ALTER TYPE … ADD VALUE inside the migration transaction).

-- AlterEnum
ALTER TYPE "RawAssetStatus" ADD VALUE 'archived';

-- AlterTable
ALTER TABLE "raw_assets" ADD COLUMN     "archive_batch_id" TEXT,
ADD COLUMN     "archived_at" TIMESTAMP(3),
ADD COLUMN     "status_before_archive" "RawAssetStatus";

-- CreateTable
CREATE TABLE "raw_archive_batches" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "created_by" TEXT NOT NULL,
    "selection" JSONB NOT NULL,
    "file_count" INTEGER NOT NULL,
    "total_bytes" BIGINT NOT NULL,
    "zip_sha256" TEXT,
    "zip_bytes" BIGINT,
    "download_count" INTEGER NOT NULL DEFAULT 0,
    "download_completed_at" TIMESTAMP(3),
    "purged_at" TIMESTAMP(3),
    "purged_by" TEXT,
    "purge_result" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "raw_archive_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "raw_archive_items" (
    "id" TEXT NOT NULL,
    "batch_id" TEXT NOT NULL,
    "raw_asset_id" TEXT NOT NULL,
    "zip_path" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "sort" INTEGER NOT NULL,

    CONSTRAINT "raw_archive_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "raw_archive_batches_code_key" ON "raw_archive_batches"("code");

-- CreateIndex
CREATE INDEX "raw_archive_batches_created_at_idx" ON "raw_archive_batches"("created_at");

-- CreateIndex
CREATE INDEX "raw_archive_items_raw_asset_id_idx" ON "raw_archive_items"("raw_asset_id");

-- CreateIndex
CREATE UNIQUE INDEX "raw_archive_items_batch_id_raw_asset_id_key" ON "raw_archive_items"("batch_id", "raw_asset_id");

-- CreateIndex
CREATE UNIQUE INDEX "raw_archive_items_batch_id_zip_path_key" ON "raw_archive_items"("batch_id", "zip_path");

-- AddForeignKey
ALTER TABLE "raw_assets" ADD CONSTRAINT "raw_assets_archive_batch_id_fkey" FOREIGN KEY ("archive_batch_id") REFERENCES "raw_archive_batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "raw_archive_items" ADD CONSTRAINT "raw_archive_items_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "raw_archive_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "raw_archive_items" ADD CONSTRAINT "raw_archive_items_raw_asset_id_fkey" FOREIGN KEY ("raw_asset_id") REFERENCES "raw_assets"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- settings (data): 원본 보관 eligibility age and purge window. ADMIN can change them via /api/admin/settings.
INSERT INTO "settings" ("id", "key", "value", "effective_from", "changed_by", "reason") VALUES
  ('set_init_raw_archive_min_age',    'raw.archive.minAgeDays',        '30', '2026-01-01T00:00:00Z', NULL, '원본 보관: 올린 지 30일 지난 원본부터 대상'),
  ('set_init_raw_archive_purge_days', 'raw.archive.purgeWindowDays',   '7',  '2026-01-01T00:00:00Z', NULL, '원본 보관: 내려받은 뒤 7일 안에만 서버에서 삭제 확정 가능')
ON CONFLICT ("key", "effective_from") DO NOTHING;
