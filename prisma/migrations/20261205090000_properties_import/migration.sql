-- 2026-12-04 owner request: one `properties` row per physical unit (호실) so a re-listed unit reuses its videos,
-- photos and fixed data ("이전 자료 불러오기"). Keys: src/lib/property-key.ts. Import service: src/server/listings/import.ts.

CREATE TYPE "ImportReviewStatus" AS ENUM ('NONE', 'REQUIRED', 'DONE');

CREATE SEQUENCE "property_no_seq" AS integer START WITH 1 MINVALUE 1;

CREATE TABLE "properties" (
    "id" TEXT NOT NULL,
    "property_no" TEXT NOT NULL DEFAULT ('P-'::text || lpad((nextval('property_no_seq'::regclass))::text, 5, '0'::text)),
    "sido" TEXT,
    "sigungu" TEXT,
    "addr_base" TEXT NOT NULL,
    "building_name" TEXT NOT NULL DEFAULT '',
    "dong" TEXT,
    "ho" TEXT,
    "normalized_key" TEXT NOT NULL,
    "building_key" TEXT NOT NULL,
    "master_listing_id" TEXT,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "properties_pkey" PRIMARY KEY ("id")
);
ALTER SEQUENCE "property_no_seq" OWNED BY "properties"."property_no";

CREATE UNIQUE INDEX "properties_property_no_key" ON "properties"("property_no");
CREATE UNIQUE INDEX "properties_normalized_key_key" ON "properties"("normalized_key");
CREATE INDEX "properties_building_key_idx" ON "properties"("building_key");

ALTER TABLE "properties" ADD CONSTRAINT "properties_property_no_format_chk" CHECK ("property_no" ~ '^P-[0-9]{5,}$');
ALTER TABLE "properties" ADD CONSTRAINT "properties_keys_chk" CHECK ("normalized_key" <> '' AND "building_key" <> '' AND left("normalized_key", length("building_key") + 1) = "building_key" || '|');

-- identity is immutable (a typo fix creates / links another property instead)
CREATE OR REPLACE FUNCTION "m15_freeze_property_keys"() RETURNS trigger AS $$
BEGIN
  IF NEW."property_no" IS DISTINCT FROM OLD."property_no" OR NEW."normalized_key" IS DISTINCT FROM OLD."normalized_key"
     OR NEW."building_key" IS DISTINCT FROM OLD."building_key" THEN
    RAISE EXCEPTION 'IMMUTABLE_PROPERTY_KEY: properties.property_no / normalized_key / building_key cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "properties_keys_frozen" BEFORE UPDATE ON "properties" FOR EACH ROW EXECUTE FUNCTION "m15_freeze_property_keys"();

ALTER TABLE "listings" ADD COLUMN "property_id" TEXT,
ADD COLUMN "imported_from_id" TEXT,
ADD COLUMN "imported_at" TIMESTAMP(3),
ADD COLUMN "imported_by" TEXT,
ADD COLUMN "import_scope" TEXT,
ADD COLUMN "legal_imported_at" TIMESTAMP(3),
ADD COLUMN "legal_confirmed_at" TIMESTAMP(3),
ADD COLUMN "first_approved_at" TIMESTAMP(3),
ADD COLUMN "imported_parts" JSONB,
ADD COLUMN "import_review" "ImportReviewStatus" NOT NULL DEFAULT 'NONE',
ADD COLUMN "import_reviewed_by" TEXT,
ADD COLUMN "import_reviewed_at" TIMESTAMP(3),
ADD COLUMN "import_review_note" TEXT;

ALTER TABLE "listings" ADD CONSTRAINT "listings_import_scope_chk" CHECK ("import_scope" IS NULL OR "import_scope" IN ('unit', 'building'));

CREATE INDEX "listings_property_id_idx" ON "listings"("property_id");

ALTER TABLE "listings" ADD CONSTRAINT "listings_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "listings" ADD CONSTRAINT "listings_imported_from_id_fkey" FOREIGN KEY ("imported_from_id") REFERENCES "listings"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "properties" ADD CONSTRAINT "properties_master_listing_id_fkey" FOREIGN KEY ("master_listing_id") REFERENCES "listings"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- "approved at least once": current approvals, plus approvals recorded in the audit log (withdraw / reject clear approvedAt)
UPDATE "listings" l SET "first_approved_at" = COALESCE(
  (SELECT min(a."at") FROM "audit_logs" a WHERE a."target_type" = 'listing' AND a."target_id" = l."id" AND a."action" IN ('listing.approve', 'listing.unhide')),
  l."approved_at");

-- per-field translation sources: rows that are not stale were made from the current Korean values
ALTER TABLE "listing_i18n" ADD COLUMN "field_sources" JSONB;
UPDATE "listing_i18n" i SET "field_sources" = COALESCE((
  SELECT jsonb_object_agg(s.k, s.src) FROM (
    SELECT f.key AS k,
           CASE f.key
             WHEN 'addr' THEN l."addr" WHEN 'mgmtItems' THEN l."mgmt_items" WHEN 'floor' THEN l."floor"
             WHEN 'moveIn' THEN l."move_in" WHEN 'parking' THEN l."parking"
             ELSE CASE WHEN f.key LIKE 'est.%' THEN l."est" ->> substr(f.key, 5) END
           END AS src
    FROM jsonb_each_text(i."fields") f
  ) s WHERE s.src IS NOT NULL), '{}'::jsonb)
FROM "listings" l
WHERE l."id" = i."listing_id" AND i."lang" <> 'ko' AND i."source_changed_at" IS NULL AND jsonb_typeof(i."fields") = 'object';
