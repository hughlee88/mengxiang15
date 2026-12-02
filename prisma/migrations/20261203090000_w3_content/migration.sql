-- W3: content registration (쇼핑 / 관광지 / 여행 상품 / 제휴 상점), content translations (machine draft + review),
-- new inquiry kinds (LAND_REPORT, SELL_REQUEST), Chinese / English store names.

-- ───────────── inquiry kinds ─────────────
-- REPORT was never used (no rows were created with it); it is the 토지 보고서 유료 요청 (HANDOFF 3.4).
ALTER TYPE "InquiryKind" RENAME VALUE 'REPORT' TO 'LAND_REPORT';
ALTER TYPE "InquiryKind" ADD VALUE 'SELL_REQUEST';
ALTER TABLE "inquiries" ADD COLUMN "details" JSONB;

-- ───────────── translation jobs for content ─────────────
ALTER TYPE "TranslationTargetType" ADD VALUE 'content';

ALTER TABLE "content_i18n"
  ADD COLUMN "machine_suggestion" JSONB,
  ADD COLUMN "source_changed_at" TIMESTAMP(3),
  ADD COLUMN "updated_by" TEXT;

-- ───────────── stores: Chinese / English names ─────────────
ALTER TABLE "stores" ADD COLUMN "name_zh" TEXT NOT NULL DEFAULT '', ADD COLUMN "name_en" TEXT NOT NULL DEFAULT '';

-- ───────────── shop items ─────────────
-- the Korean defect text moves to the Korean original row of content_i18n (extra.defect) so it is translated and
-- reviewed like every other customer-visible text
INSERT INTO "content_i18n" ("id", "owner_type", "owner_id", "lang", "title", "desc", "tags", "extra", "source", "review_status", "created_at", "updated_at")
SELECT 'ci_' || md5(random()::text || s."id"), 'SHOP_ITEM', s."id", 'ko', '', '', ARRAY[]::TEXT[], jsonb_build_object('defect', s."defect"), 'original', 'draft', now(), now()
FROM "shop_items" s
WHERE s."defect" <> ''
ON CONFLICT ("owner_type", "owner_id", "lang") DO UPDATE SET "extra" = COALESCE("content_i18n"."extra", '{}'::jsonb) || EXCLUDED."extra";

ALTER TABLE "shop_items" DROP COLUMN "defect",
  ADD COLUMN "approved_at" TIMESTAMP(3),
  ADD COLUMN "approved_by" TEXT,
  ADD COLUMN "hidden_at" TIMESTAMP(3),
  ADD COLUMN "reject_reason" TEXT,
  ADD COLUMN "stock" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "submitted_at" TIMESTAMP(3),
  ADD COLUMN "updated_by" TEXT;
ALTER TABLE "shop_items" ADD CONSTRAINT "shop_items_price_chk" CHECK ("price" >= 0);
ALTER TABLE "shop_items" ADD CONSTRAINT "shop_items_stock_chk" CHECK ("stock" >= 0);
ALTER TABLE "shop_items" ADD CONSTRAINT "shop_items_seller_chk" CHECK (("seller_type" = 'PLATFORM' AND "seller_id" IS NULL) OR ("seller_type" <> 'PLATFORM' AND "seller_id" IS NOT NULL));
CREATE INDEX "shop_items_seller_type_seller_id_idx" ON "shop_items"("seller_type", "seller_id");
CREATE INDEX "shop_items_status_submitted_at_idx" ON "shop_items"("status", "submitted_at");

-- ───────────── tours ─────────────
ALTER TABLE "tours"
  ADD COLUMN "approved_at" TIMESTAMP(3),
  ADD COLUMN "approved_by" TEXT,
  ADD COLUMN "area" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "hidden_at" TIMESTAMP(3),
  ADD COLUMN "map_url" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "reject_reason" TEXT,
  ADD COLUMN "submitted_at" TIMESTAMP(3),
  ADD COLUMN "updated_by" TEXT;
CREATE INDEX "tours_status_submitted_at_idx" ON "tours"("status", "submitted_at");
CREATE INDEX "tours_agency_id_idx" ON "tours"("agency_id");

-- ───────────── travel products ─────────────
ALTER TABLE "travel_products"
  ADD COLUMN "approved_at" TIMESTAMP(3),
  ADD COLUMN "approved_by" TEXT,
  ADD COLUMN "days" INTEGER,
  ADD COLUMN "hidden_at" TIMESTAMP(3),
  ADD COLUMN "min_people" INTEGER,
  ADD COLUMN "reject_reason" TEXT,
  ADD COLUMN "submitted_at" TIMESTAMP(3),
  ADD COLUMN "updated_by" TEXT;
ALTER TABLE "travel_products" ADD CONSTRAINT "travel_products_price_chk" CHECK ("price" >= 0);
ALTER TABLE "travel_products" ADD CONSTRAINT "travel_products_people_chk"
  CHECK (("capacity" IS NULL OR "capacity" > 0) AND ("min_people" IS NULL OR "min_people" > 0) AND ("days" IS NULL OR "days" > 0)
         AND ("capacity" IS NULL OR "min_people" IS NULL OR "min_people" <= "capacity"));
CREATE INDEX "travel_products_status_submitted_at_idx" ON "travel_products"("status", "submitted_at");
CREATE INDEX "travel_products_agency_id_idx" ON "travel_products"("agency_id");
CREATE INDEX "travel_products_tour_id_idx" ON "travel_products"("tour_id");

-- ───────────── partners (제휴 상점) ─────────────
ALTER TABLE "partners"
  ADD COLUMN "approved_at" TIMESTAMP(3),
  ADD COLUMN "approved_by" TEXT,
  ADD COLUMN "category" TEXT NOT NULL DEFAULT 'other',
  ADD COLUMN "coupon_code" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "created_by" TEXT,
  ADD COLUMN "hidden_at" TIMESTAMP(3),
  ADD COLUMN "map_url" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "reject_reason" TEXT,
  ADD COLUMN "submitted_at" TIMESTAMP(3),
  ADD COLUMN "updated_by" TEXT,
  ADD COLUMN "wechat_id" TEXT NOT NULL DEFAULT '';
CREATE INDEX "partners_status_submitted_at_idx" ON "partners"("status", "submitted_at");
