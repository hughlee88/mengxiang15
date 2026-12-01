-- 물건 번호 (listing number): R-00001 (rent) / E-00001 (estate), issued once at creation, immutable.
-- One Postgres sequence per sec; the application takes nextval() inside the create transaction
-- (src/server/listings/number.ts). Gaps (rolled-back creates) are acceptable.

CREATE SEQUENCE "listing_no_rent_seq" AS integer START WITH 1 MINVALUE 1;
CREATE SEQUENCE "listing_no_estate_seq" AS integer START WITH 1 MINVALUE 1;

ALTER TABLE "listings" ADD COLUMN "listing_no" TEXT;

-- backfill existing listings in creation order
UPDATE "listings" l SET "listing_no" = x.no
FROM (
  SELECT s.id,
         CASE s.sec WHEN 'rent' THEN 'R-' ELSE 'E-' END
           || lpad(s.n::text, GREATEST(5, length(s.n::text)), '0') AS no
  FROM (
    SELECT o.id, o.sec,
           CASE o.sec WHEN 'rent' THEN nextval('listing_no_rent_seq') ELSE nextval('listing_no_estate_seq') END AS n
    FROM (SELECT id, sec FROM "listings" ORDER BY created_at, id) o
  ) s
) x
WHERE l.id = x.id;

ALTER TABLE "listings" ALTER COLUMN "listing_no" SET NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "listings_listing_no_key" ON "listings"("listing_no");

ALTER TABLE "listings" ADD CONSTRAINT "listings_listing_no_format_chk" CHECK (
  "listing_no" ~ '^[RE]-[0-9]{5,}$' AND left("listing_no", 1) = CASE "sec" WHEN 'rent' THEN 'R' ELSE 'E' END);

-- immutable once issued (sec cannot change either: the number's prefix depends on it)
CREATE OR REPLACE FUNCTION "m15_freeze_listing_no"() RETURNS trigger AS $$
BEGIN
  IF NEW."listing_no" IS DISTINCT FROM OLD."listing_no" OR NEW."sec" IS DISTINCT FROM OLD."sec" THEN
    RAISE EXCEPTION 'IMMUTABLE_LISTING_NO: listings.listing_no / sec cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "listings_listing_no_frozen" BEFORE UPDATE ON "listings" FOR EACH ROW EXECUTE FUNCTION "m15_freeze_listing_no"();
