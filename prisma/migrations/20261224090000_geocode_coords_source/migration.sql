-- Automatic coordinates (owner decision 2026-12-12): the Korean address of a listing / tour / partner is geocoded
-- server-side (Kakao Local API, optional KAKAO_REST_API_KEY) when staff did not enter a point themselves.
-- Additive only: three nullable columns per table + a check. Existing points were all entered by staff → 'manual'
-- (never overwritten by the geocoder). Listing points are now public and exact (the ~500 m approximation was cancelled;
-- no data change needed for that).
ALTER TABLE "listings" ADD COLUMN "coords_source" TEXT, ADD COLUMN "geocode_tried_at" TIMESTAMP(3), ADD COLUMN "geocode_addr_hash" TEXT;
ALTER TABLE "tours" ADD COLUMN "coords_source" TEXT, ADD COLUMN "geocode_tried_at" TIMESTAMP(3), ADD COLUMN "geocode_addr_hash" TEXT;
ALTER TABLE "partners" ADD COLUMN "coords_source" TEXT, ADD COLUMN "geocode_tried_at" TIMESTAMP(3), ADD COLUMN "geocode_addr_hash" TEXT;

ALTER TABLE "listings" ADD CONSTRAINT "listings_coords_source_check" CHECK ("coords_source" IS NULL OR "coords_source" IN ('manual', 'geocoded'));
ALTER TABLE "tours" ADD CONSTRAINT "tours_coords_source_check" CHECK ("coords_source" IS NULL OR "coords_source" IN ('manual', 'geocoded'));
ALTER TABLE "partners" ADD CONSTRAINT "partners_coords_source_check" CHECK ("coords_source" IS NULL OR "coords_source" IN ('manual', 'geocoded'));

UPDATE "listings" SET "coords_source" = 'manual' WHERE "lat" IS NOT NULL AND "coords_source" IS NULL;
UPDATE "tours" SET "coords_source" = 'manual' WHERE "lat" IS NOT NULL AND "coords_source" IS NULL;
UPDATE "partners" SET "coords_source" = 'manual' WHERE "lat" IS NOT NULL AND "coords_source" IS NULL;
