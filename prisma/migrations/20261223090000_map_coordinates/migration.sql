-- Map coordinates (owner decision 2026-12-10): optional WGS-84 point (decimal degrees, 6 places ≈ 0.1 m) on 부동산 물건,
-- 관광지 and 제휴 상점. Additive only (nullable columns, no data change). The application accepts only points inside a
-- loose Jeju box (lat 33.0–34.0, lng 126.0–127.0, src/lib/geo.ts); the DB only guarantees both-or-neither.
-- Listing points are staff-only; customers get them snapped to a ~500 m grid. Tour / partner points are public.
ALTER TABLE "listings" ADD COLUMN "lat" DECIMAL(9,6), ADD COLUMN "lng" DECIMAL(9,6);
ALTER TABLE "tours" ADD COLUMN "lat" DECIMAL(9,6), ADD COLUMN "lng" DECIMAL(9,6);
ALTER TABLE "partners" ADD COLUMN "lat" DECIMAL(9,6), ADD COLUMN "lng" DECIMAL(9,6);

ALTER TABLE "listings" ADD CONSTRAINT "listings_lat_lng_pair" CHECK (("lat" IS NULL) = ("lng" IS NULL));
ALTER TABLE "tours" ADD CONSTRAINT "tours_lat_lng_pair" CHECK (("lat" IS NULL) = ("lng" IS NULL));
ALTER TABLE "partners" ADD CONSTRAINT "partners_lat_lng_pair" CHECK (("lat" IS NULL) = ("lng" IS NULL));
