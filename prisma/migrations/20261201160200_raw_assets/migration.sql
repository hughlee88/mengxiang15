-- 자료 올리기: original files uploaded by brokers per listing (raw_assets) + upload size limits (settings).

-- CreateEnum
CREATE TYPE "RawAssetKind" AS ENUM ('video', 'photo', 'document');
CREATE TYPE "RawAssetStatus" AS ENUM ('uploaded', 'in_use', 'discarded');
CREATE TYPE "RawAssetPurpose" AS ENUM ('listing', 'contract');

-- CreateTable
CREATE TABLE "raw_assets" (
    "id" TEXT NOT NULL,
    "listing_id" TEXT NOT NULL,
    "kind" "RawAssetKind" NOT NULL,
    "purpose" "RawAssetPurpose" NOT NULL DEFAULT 'listing',
    "original_name" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "uploaded_by" TEXT NOT NULL,
    "status" "RawAssetStatus" NOT NULL DEFAULT 'uploaded',
    "note" TEXT NOT NULL DEFAULT '',
    "promoted_media_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "raw_assets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "raw_assets_storage_key_key" ON "raw_assets"("storage_key");
CREATE INDEX "raw_assets_listing_id_purpose_created_at_idx" ON "raw_assets"("listing_id", "purpose", "created_at");
CREATE INDEX "raw_assets_sha256_idx" ON "raw_assets"("sha256");

-- AddForeignKey
ALTER TABLE "raw_assets" ADD CONSTRAINT "raw_assets_listing_id_fkey" FOREIGN KEY ("listing_id") REFERENCES "listings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "raw_assets" ADD CONSTRAINT "raw_assets_values_chk" CHECK (
  "size_bytes" > 0 AND "sha256" ~ '^[0-9a-f]{64}$' AND length("original_name") BETWEEN 1 AND 255
  AND ("purpose" = 'listing' OR "kind" = 'document'));

-- Upload size limits (bytes) per raw kind. DATA, change via /api/admin/settings.
INSERT INTO "settings" ("id", "key", "value", "effective_from", "changed_by", "reason") VALUES
  ('set_init_raw_max_video',    'raw.maxBytes.video',    '2147483648', '2026-01-01T00:00:00Z', NULL, '원본 동영상 최대 2 GiB (2026-12-01 결정)'),
  ('set_init_raw_max_photo',    'raw.maxBytes.photo',    '52428800',   '2026-01-01T00:00:00Z', NULL, '원본 사진 최대 50 MiB (2026-12-01 결정)'),
  ('set_init_raw_max_document', 'raw.maxBytes.document', '31457280',   '2026-01-01T00:00:00Z', NULL, '서류(PDF·이미지) 최대 30 MiB (2026-12-01 결정)')
ON CONFLICT ("key", "effective_from") DO NOTHING;
