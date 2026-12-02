-- 2026-12-02 owner decisions:
--  (1) travel agencies get Chinese / English names like stores (customer tour / travel-product pages)
--  (2) 我要卖 (SELL_REQUEST) may attach photos — uploaded anonymously before submit, bound to the visitor cookie,
--      linked to the inquiry on submit, ADMIN-only. The maximum count / size are settings (data, not code).

-- ───────────── agencies: Chinese / English names ─────────────
ALTER TABLE "agencies" ADD COLUMN "name_en" TEXT NOT NULL DEFAULT '',
ADD COLUMN "name_zh" TEXT NOT NULL DEFAULT '';

-- ───────────── sell request photos ─────────────
CREATE TABLE "sell_request_photos" (
    "id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "visitor_id" TEXT NOT NULL,
    "ip_hash" TEXT,
    "inquiry_id" TEXT,
    "sort" INTEGER,
    "storage_key" TEXT NOT NULL,
    "thumb_key" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "source_mime" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "linked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sell_request_photos_pkey" PRIMARY KEY ("id"),
    -- linked ⇔ inquiry set; stored files always live under private/sell/ (never public)
    CONSTRAINT "sell_request_photos_link_chk" CHECK (("inquiry_id" IS NULL) = ("linked_at" IS NULL)),
    CONSTRAINT "sell_request_photos_key_chk" CHECK ("storage_key" LIKE 'private/sell/%' AND "thumb_key" LIKE 'private/sell/%'),
    CONSTRAINT "sell_request_photos_values_chk" CHECK ("size_bytes" > 0 AND "width" > 0 AND "height" > 0 AND ("sort" IS NULL OR "sort" >= 0))
);

CREATE UNIQUE INDEX "sell_request_photos_token_hash_key" ON "sell_request_photos"("token_hash");
CREATE INDEX "sell_request_photos_inquiry_id_sort_idx" ON "sell_request_photos"("inquiry_id", "sort");
CREATE INDEX "sell_request_photos_visitor_id_created_at_idx" ON "sell_request_photos"("visitor_id", "created_at");
CREATE INDEX "sell_request_photos_inquiry_id_created_at_idx" ON "sell_request_photos"("inquiry_id", "created_at");

ALTER TABLE "sell_request_photos" ADD CONSTRAINT "sell_request_photos_inquiry_id_fkey" FOREIGN KEY ("inquiry_id") REFERENCES "inquiries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- a linked photo stays with its inquiry (no re-linking to another inquiry)
CREATE OR REPLACE FUNCTION "m15_sell_photo_link_guard"() RETURNS trigger AS $$
BEGIN
  IF OLD."inquiry_id" IS NOT NULL AND NEW."inquiry_id" IS DISTINCT FROM OLD."inquiry_id" THEN
    RAISE EXCEPTION 'sell_request_photos: a linked photo cannot be moved to another inquiry';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "sell_request_photos_link_guard" BEFORE UPDATE ON "sell_request_photos" FOR EACH ROW EXECUTE FUNCTION "m15_sell_photo_link_guard"();

-- ───────────── settings (DATA; change via /api/admin/settings) ─────────────
INSERT INTO "settings" ("id", "key", "value", "effective_from", "changed_by", "reason") VALUES
  ('set_init_sell_max_photos', 'sellRequest.maxPhotos',      '3',        '2026-01-01T00:00:00Z', NULL, '2026-12-02 사업자 결정: 我要卖 사진 최대 3장'),
  ('set_init_sell_photo_bytes', 'sellRequest.photoMaxBytes', '10485760', '2026-01-01T00:00:00Z', NULL, '2026-12-02 사업자 결정: 我要卖 사진 1장 최대 10MB')
ON CONFLICT ("key", "effective_from") DO NOTHING;
