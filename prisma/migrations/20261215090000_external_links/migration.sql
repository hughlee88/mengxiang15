-- Optional external link (homepage / landing / promo page made by the business itself) on 제휴 상점, 쇼핑 상품,
-- 관광지, 여행 상품, 여행사 and 부동산 물건. Plain nullable TEXT: NULL = no link. The application stores only the
-- normalized http(s) href (src/lib/external-link.ts, max 500 chars). One value per row (not translated).
ALTER TABLE "partners" ADD COLUMN "link_url" TEXT;
ALTER TABLE "shop_items" ADD COLUMN "link_url" TEXT;
ALTER TABLE "tours" ADD COLUMN "link_url" TEXT;
ALTER TABLE "travel_products" ADD COLUMN "link_url" TEXT;
ALTER TABLE "agencies" ADD COLUMN "link_url" TEXT;
ALTER TABLE "listings" ADD COLUMN "link_url" TEXT;
