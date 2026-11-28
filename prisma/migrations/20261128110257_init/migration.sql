-- CreateEnum
CREATE TYPE "Role" AS ENUM ('ADMIN', 'BROKER', 'INTERPRETER', 'STORE', 'AGENCY', 'ADVERTISER', 'SELLER', 'CUSTOMER');

-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'DISABLED');

-- CreateEnum
CREATE TYPE "Lang" AS ENUM ('zh-CN', 'ko', 'en');

-- CreateEnum
CREATE TYPE "ListingSec" AS ENUM ('rent', 'estate');

-- CreateEnum
CREATE TYPE "PropertyType" AS ENUM ('apt', 'house', 'officetel', 'shop', 'land');

-- CreateEnum
CREATE TYPE "ListingStatus" AS ENUM ('draft', 'pending', 'approved', 'hidden');

-- CreateEnum
CREATE TYPE "RentArea" AS ENUM ('nohyeong', 'yeon', 'other');

-- CreateEnum
CREATE TYPE "ObjType" AS ENUM ('APT', 'HOUSE', 'MULTIPLEX', 'MULTI_HOUSEHOLD', 'OFFICETEL', 'SHOP', 'LAND');

-- CreateEnum
CREATE TYPE "DealType" AS ENUM ('MONTHLY', 'JEONSE', 'SALE', 'LEASE');

-- CreateEnum
CREATE TYPE "Direction" AS ENUM ('S', 'SE', 'SW', 'E', 'W', 'N', 'NE', 'NW');

-- CreateEnum
CREATE TYPE "TranslationSource" AS ENUM ('original', 'machine', 'human');

-- CreateEnum
CREATE TYPE "ReviewStatus" AS ENUM ('draft', 'reviewed', 'published');

-- CreateEnum
CREATE TYPE "MediaOwnerType" AS ENUM ('LISTING', 'SHOP_ITEM', 'TOUR', 'TRAVEL_PRODUCT', 'PARTNER', 'STORE');

-- CreateEnum
CREATE TYPE "MediaCategory" AS ENUM ('main', 'extra', 'exterior', 'entrance', 'room', 'living', 'bath', 'kitchen', 'balcony', 'view', 'items', 'defects', 'mapWide', 'mapDetail', 'photo', 'video');

-- CreateEnum
CREATE TYPE "MediaKind" AS ENUM ('video', 'photo');

-- CreateEnum
CREATE TYPE "MediaProcessStatus" AS ENUM ('uploaded', 'processing', 'ready', 'failed');

-- CreateEnum
CREATE TYPE "DefectLevel" AS ENUM ('severe', 'moderate', 'minor');

-- CreateEnum
CREATE TYPE "StoreStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'CLOSED');

-- CreateEnum
CREATE TYPE "InquiryKind" AS ENUM ('RENT', 'ESTATE', 'SHOP', 'TOUR', 'TRAVEL', 'AD', 'ASK', 'REPORT');

-- CreateEnum
CREATE TYPE "InquiryStatus" AS ENUM ('NEW', 'CONTACTED', 'CONTRACTED', 'CLOSED');

-- CreateEnum
CREATE TYPE "AttributionMethod" AS ENUM ('AUTO_SINGLE', 'CUSTOMER_CHOICE', 'ADMIN_OVERRIDE', 'NONE');

-- CreateEnum
CREATE TYPE "FeePropertyClass" AS ENUM ('HOUSING', 'OFFICETEL', 'OTHER');

-- CreateEnum
CREATE TYPE "FeeDealKind" AS ENUM ('SALE', 'LEASE');

-- CreateEnum
CREATE TYPE "FeeSide" AS ENUM ('TENANT', 'LANDLORD', 'BUYER', 'SELLER');

-- CreateEnum
CREATE TYPE "SplitParty" AS ENUM ('BROKER', 'PLATFORM', 'STORE', 'INTERPRETER');

-- CreateEnum
CREATE TYPE "IncentiveType" AS ENUM ('CONSULT', 'CONTRACT');

-- CreateEnum
CREATE TYPE "IncentiveStatus" AS ENUM ('ESTIMATED', 'CONFIRMED', 'PAID', 'CANCELLED');

-- CreateEnum
CREATE TYPE "OrderKind" AS ENUM ('SHOP', 'TRAVEL');

-- CreateEnum
CREATE TYPE "SalesCategory" AS ENUM ('LUXURY', 'LIVING', 'SPECIAL', 'TRAVEL');

-- CreateEnum
CREATE TYPE "SellerType" AS ENUM ('PLATFORM', 'SELLER', 'AGENCY');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('PENDING', 'CONFIRMED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "SettlementStatus" AS ENUM ('DRAFT', 'CONFIRMED', 'PAID');

-- CreateEnum
CREATE TYPE "PayeeType" AS ENUM ('STORE', 'SELLER', 'AGENCY', 'BROKER_OFFICE', 'INTERPRETER');

-- CreateEnum
CREATE TYPE "PayoutStatus" AS ENUM ('PENDING', 'PAID', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ShopCategory" AS ENUM ('luxury', 'living', 'special');

-- CreateEnum
CREATE TYPE "ItemCondition" AS ENUM ('NEW', 'USED');

-- CreateEnum
CREATE TYPE "ContentStatus" AS ENUM ('draft', 'pending', 'approved', 'hidden', 'sold');

-- CreateEnum
CREATE TYPE "QaStatus" AS ENUM ('OPEN', 'ANSWERED', 'CLOSED');

-- CreateEnum
CREATE TYPE "NotificationChannel" AS ENUM ('KAKAO', 'EMAIL');

-- CreateEnum
CREATE TYPE "NotificationStatus" AS ENUM ('QUEUED', 'SENT', 'FAILED', 'SKIPPED');

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "role" "Role" NOT NULL,
    "email" TEXT,
    "wechat_id" TEXT,
    "password_hash" TEXT,
    "pin_hash" TEXT,
    "name" TEXT,
    "phone" TEXT,
    "nickname" TEXT,
    "office_id" TEXT,
    "store_id" TEXT,
    "agency_id" TEXT,
    "partner_id" TEXT,
    "totp_secret" TEXT,
    "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
    "failed_attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMP(3),
    "last_login_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ip" TEXT,
    "ua" TEXT,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" BIGSERIAL NOT NULL,
    "actor_id" TEXT,
    "actor_role" "Role",
    "action" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "ip" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pii_access_logs" (
    "id" BIGSERIAL NOT NULL,
    "actor_id" TEXT NOT NULL,
    "actor_role" "Role" NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,
    "fields" TEXT[],
    "purpose" TEXT,
    "ip" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pii_access_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "broker_offices" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "addr" TEXT NOT NULL DEFAULT '',
    "tel" TEXT NOT NULL DEFAULT '',
    "reg_no" TEXT NOT NULL DEFAULT '',
    "broker_name" TEXT NOT NULL DEFAULT '',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "broker_offices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "listings" (
    "id" TEXT NOT NULL,
    "sec" "ListingSec" NOT NULL,
    "ptype" "PropertyType",
    "area" "RentArea",
    "office_id" TEXT NOT NULL,
    "status" "ListingStatus" NOT NULL DEFAULT 'draft',
    "addr" TEXT,
    "area_m2" DECIMAL(10,2),
    "obj_type" "ObjType",
    "deal_type" "DealType",
    "deposit" BIGINT,
    "rent" BIGINT,
    "sale" BIGINT,
    "mgmt_fee" BIGINT,
    "mgmt_items" TEXT,
    "floors_total" INTEGER,
    "floor" TEXT,
    "approval_date" DATE,
    "direction" "Direction",
    "rooms" INTEGER,
    "baths" INTEGER,
    "move_in" TEXT,
    "parking" TEXT,
    "min_months" INTEGER,
    "max_people" INTEGER,
    "extra_ok" BOOLEAN,
    "extra_fee" BIGINT,
    "penalty" BIGINT,
    "est" JSONB,
    "created_by" TEXT NOT NULL,
    "updated_by" TEXT,
    "submitted_at" TIMESTAMP(3),
    "approved_by" TEXT,
    "approved_at" TIMESTAMP(3),
    "reject_reason" TEXT,
    "hidden_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "listings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "listing_i18n" (
    "id" TEXT NOT NULL,
    "listing_id" TEXT NOT NULL,
    "lang" "Lang" NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "desc" TEXT NOT NULL DEFAULT '',
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "source" "TranslationSource" NOT NULL DEFAULT 'original',
    "review_status" "ReviewStatus" NOT NULL DEFAULT 'draft',
    "reviewed_by" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "updated_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "listing_i18n_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "content_i18n" (
    "id" TEXT NOT NULL,
    "owner_type" "MediaOwnerType" NOT NULL,
    "owner_id" TEXT NOT NULL,
    "lang" "Lang" NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "desc" TEXT NOT NULL DEFAULT '',
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "extra" JSONB,
    "source" "TranslationSource" NOT NULL DEFAULT 'original',
    "review_status" "ReviewStatus" NOT NULL DEFAULT 'draft',
    "reviewed_by" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "content_i18n_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media" (
    "id" TEXT NOT NULL,
    "listing_id" TEXT,
    "owner_type" "MediaOwnerType" NOT NULL,
    "owner_id" TEXT NOT NULL,
    "category" "MediaCategory" NOT NULL,
    "kind" "MediaKind" NOT NULL,
    "storage_key" TEXT NOT NULL,
    "thumb_key" TEXT,
    "mime" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "duration_sec" INTEGER,
    "width" INTEGER,
    "height" INTEGER,
    "process_status" "MediaProcessStatus" NOT NULL DEFAULT 'uploaded',
    "flag" TEXT,
    "defect_level" "DefectLevel",
    "note_zh" TEXT,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "uploaded_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "media_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stores" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "addr" TEXT NOT NULL DEFAULT '',
    "owner_name" TEXT NOT NULL DEFAULT '',
    "phone" TEXT NOT NULL DEFAULT '',
    "bank_name" TEXT NOT NULL DEFAULT '',
    "bank_account" TEXT NOT NULL DEFAULT '',
    "account_holder" TEXT NOT NULL DEFAULT '',
    "biz_reg_no" TEXT NOT NULL DEFAULT '',
    "industry" TEXT NOT NULL DEFAULT '',
    "memo" TEXT NOT NULL DEFAULT '',
    "photo_key" TEXT,
    "status" "StoreStatus" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stores_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "visitors" (
    "id" TEXT NOT NULL,
    "user_id" TEXT,
    "first_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "visitors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scans" (
    "id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "visitor_id" TEXT NOT NULL,
    "user_id" TEXT,
    "scanned_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ip_hash" TEXT,
    "ua" TEXT,

    CONSTRAINT "scans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inquiries" (
    "id" TEXT NOT NULL,
    "kind" "InquiryKind" NOT NULL,
    "target_type" TEXT,
    "target_id" TEXT,
    "visitor_id" TEXT,
    "user_id" TEXT,
    "wechat_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "check_in" DATE,
    "check_out" DATE,
    "people" INTEGER,
    "note" TEXT NOT NULL DEFAULT '',
    "flag" TEXT,
    "lang" "Lang" NOT NULL DEFAULT 'zh-CN',
    "status" "InquiryStatus" NOT NULL DEFAULT 'NEW',
    "consulted_at" TIMESTAMP(3),
    "contracted_at" TIMESTAMP(3),
    "paid_at" TIMESTAMP(3),
    "closed_at" TIMESTAMP(3),
    "deposit" BIGINT,
    "monthly_rent" BIGINT,
    "contract_amount" BIGINT,
    "office_id" TEXT,
    "interpreter_id" TEXT,
    "store_id" TEXT,
    "attribution_method" "AttributionMethod" NOT NULL DEFAULT 'NONE',
    "candidate_store_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "consent_at" TIMESTAMP(3) NOT NULL,
    "consent_version" TEXT NOT NULL,
    "first_response_at" TIMESTAMP(3),
    "reminder_sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "inquiries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inquiry_status_history" (
    "id" TEXT NOT NULL,
    "inquiry_id" TEXT NOT NULL,
    "from" "InquiryStatus",
    "to" "InquiryStatus" NOT NULL,
    "changed_by" TEXT,
    "note" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inquiry_status_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inquiry_attribution_changes" (
    "id" TEXT NOT NULL,
    "inquiry_id" TEXT NOT NULL,
    "from_store_id" TEXT,
    "to_store_id" TEXT,
    "method" "AttributionMethod" NOT NULL,
    "changed_by" TEXT,
    "reason" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inquiry_attribution_changes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fee_brackets" (
    "id" TEXT NOT NULL,
    "table_version" INTEGER NOT NULL,
    "effective_from" TIMESTAMP(3) NOT NULL,
    "property_class" "FeePropertyClass" NOT NULL,
    "deal_kind" "FeeDealKind" NOT NULL,
    "min_amount" BIGINT NOT NULL,
    "max_amount" BIGINT,
    "rate_bp" INTEGER NOT NULL,
    "cap_amount" BIGINT,
    "note" TEXT,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fee_brackets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settings" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "effective_from" TIMESTAMP(3) NOT NULL,
    "changed_by" TEXT,
    "reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brokerage_fees" (
    "id" TEXT NOT NULL,
    "inquiry_id" TEXT NOT NULL,
    "side" "FeeSide" NOT NULL,
    "transaction_amount" BIGINT NOT NULL,
    "rate_applied_bp" INTEGER,
    "cap_amount" BIGINT,
    "fee_amount" BIGINT NOT NULL,
    "bracket_id" TEXT,
    "settings_version" JSONB,
    "manual" BOOLEAN NOT NULL DEFAULT false,
    "manual_note" TEXT,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "brokerage_fees_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fee_splits" (
    "id" TEXT NOT NULL,
    "fee_id" TEXT NOT NULL,
    "party" "SplitParty" NOT NULL,
    "party_id" TEXT,
    "ratio_pm" INTEGER NOT NULL,
    "amount" BIGINT NOT NULL,

    CONSTRAINT "fee_splits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "incentives" (
    "id" TEXT NOT NULL,
    "store_id" TEXT NOT NULL,
    "inquiry_id" TEXT NOT NULL,
    "type" "IncentiveType" NOT NULL,
    "amount" BIGINT NOT NULL,
    "earned_at" TIMESTAMP(3) NOT NULL,
    "settle_month" TEXT NOT NULL,
    "status" "IncentiveStatus" NOT NULL DEFAULT 'ESTIMATED',
    "payout_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "incentives_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orders" (
    "id" TEXT NOT NULL,
    "kind" "OrderKind" NOT NULL,
    "category" "SalesCategory" NOT NULL,
    "item_id" TEXT NOT NULL,
    "seller_type" "SellerType" NOT NULL,
    "seller_id" TEXT,
    "user_id" TEXT,
    "visitor_id" TEXT,
    "store_id" TEXT,
    "qty" INTEGER NOT NULL DEFAULT 1,
    "unit_price" BIGINT NOT NULL,
    "amount" BIGINT NOT NULL,
    "platform_fee" BIGINT NOT NULL,
    "vat_on_fee" BIGINT NOT NULL,
    "net_to_seller" BIGINT NOT NULL,
    "payment_status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "confirmed_by" TEXT,
    "confirmed_at" TIMESTAMP(3),
    "refund_amount" BIGINT NOT NULL DEFAULT 0,
    "refunded_at" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),
    "settle_month" TEXT,
    "settlement_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seller_settlements" (
    "id" TEXT NOT NULL,
    "seller_type" "SellerType" NOT NULL,
    "seller_id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "gross_amount" BIGINT NOT NULL,
    "refund_amount" BIGINT NOT NULL,
    "platform_fee" BIGINT NOT NULL,
    "vat_on_fee" BIGINT NOT NULL,
    "net_amount" BIGINT NOT NULL,
    "status" "SettlementStatus" NOT NULL DEFAULT 'DRAFT',
    "payout_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "seller_settlements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payouts" (
    "id" TEXT NOT NULL,
    "payee_type" "PayeeType" NOT NULL,
    "payee_id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "total" BIGINT NOT NULL,
    "due_date" DATE NOT NULL,
    "status" "PayoutStatus" NOT NULL DEFAULT 'PENDING',
    "paid_at" TIMESTAMP(3),
    "paid_by" TEXT,
    "bank_ref" TEXT,
    "memo" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payouts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agencies" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "contact_name" TEXT NOT NULL DEFAULT '',
    "phone" TEXT NOT NULL DEFAULT '',
    "wechat_id" TEXT NOT NULL DEFAULT '',
    "bank_name" TEXT NOT NULL DEFAULT '',
    "bank_account" TEXT NOT NULL DEFAULT '',
    "account_holder" TEXT NOT NULL DEFAULT '',
    "biz_reg_no" TEXT NOT NULL DEFAULT '',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agencies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shop_items" (
    "id" TEXT NOT NULL,
    "cat" "ShopCategory" NOT NULL,
    "cond" "ItemCondition" NOT NULL,
    "price" BIGINT NOT NULL,
    "defect" TEXT NOT NULL DEFAULT '',
    "seller_type" "SellerType" NOT NULL,
    "seller_id" TEXT,
    "official" BOOLEAN NOT NULL DEFAULT false,
    "auth_certified" BOOLEAN NOT NULL DEFAULT false,
    "status" "ContentStatus" NOT NULL DEFAULT 'draft',
    "sort" INTEGER NOT NULL DEFAULT 0,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shop_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tours" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT,
    "staff_name" TEXT NOT NULL DEFAULT '',
    "wechat_id" TEXT NOT NULL DEFAULT '',
    "status" "ContentStatus" NOT NULL DEFAULT 'draft',
    "sort" INTEGER NOT NULL DEFAULT 0,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tours_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "travel_products" (
    "id" TEXT NOT NULL,
    "agency_id" TEXT,
    "tour_id" TEXT,
    "price" BIGINT NOT NULL,
    "unit" TEXT NOT NULL DEFAULT 'per_person',
    "capacity" INTEGER,
    "status" "ContentStatus" NOT NULL DEFAULT 'draft',
    "sort" INTEGER NOT NULL DEFAULT 0,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "travel_products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "partners" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "area" TEXT NOT NULL DEFAULT '',
    "phone" TEXT NOT NULL DEFAULT '',
    "status" "ContentStatus" NOT NULL DEFAULT 'draft',
    "sort" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "partners_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "favorites" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "favorites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qa_threads" (
    "id" TEXT NOT NULL,
    "user_id" TEXT,
    "visitor_id" TEXT,
    "inquiry_id" TEXT,
    "subject" TEXT NOT NULL,
    "status" "QaStatus" NOT NULL DEFAULT 'OPEN',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "qa_threads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qa_messages" (
    "id" TEXT NOT NULL,
    "thread_id" TEXT NOT NULL,
    "author_id" TEXT,
    "author_role" "Role",
    "body" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "qa_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" TEXT NOT NULL,
    "channel" "NotificationChannel" NOT NULL,
    "recipient" TEXT NOT NULL,
    "recipient_user_id" TEXT,
    "template" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "NotificationStatus" NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "related_type" TEXT,
    "related_id" TEXT,
    "sent_at" TIMESTAMP(3),
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "page_views" (
    "id" BIGSERIAL NOT NULL,
    "visitor_id" TEXT,
    "user_id" TEXT,
    "path" TEXT NOT NULL,
    "store_id" TEXT,
    "lang" "Lang",
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "page_views_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "feature_flags" (
    "key" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "description" TEXT NOT NULL DEFAULT '',
    "updated_by" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "feature_flags_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_wechat_id_key" ON "users"("wechat_id");

-- CreateIndex
CREATE INDEX "users_role_idx" ON "users"("role");

-- CreateIndex
CREATE INDEX "users_office_id_idx" ON "users"("office_id");

-- CreateIndex
CREATE INDEX "users_store_id_idx" ON "users"("store_id");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_token_hash_key" ON "sessions"("token_hash");

-- CreateIndex
CREATE INDEX "sessions_user_id_idx" ON "sessions"("user_id");

-- CreateIndex
CREATE INDEX "sessions_expires_at_idx" ON "sessions"("expires_at");

-- CreateIndex
CREATE INDEX "audit_logs_target_type_target_id_idx" ON "audit_logs"("target_type", "target_id");

-- CreateIndex
CREATE INDEX "audit_logs_actor_id_idx" ON "audit_logs"("actor_id");

-- CreateIndex
CREATE INDEX "audit_logs_at_idx" ON "audit_logs"("at");

-- CreateIndex
CREATE INDEX "pii_access_logs_target_type_target_id_idx" ON "pii_access_logs"("target_type", "target_id");

-- CreateIndex
CREATE INDEX "pii_access_logs_actor_id_idx" ON "pii_access_logs"("actor_id");

-- CreateIndex
CREATE INDEX "pii_access_logs_at_idx" ON "pii_access_logs"("at");

-- CreateIndex
CREATE INDEX "listings_sec_status_idx" ON "listings"("sec", "status");

-- CreateIndex
CREATE INDEX "listings_office_id_idx" ON "listings"("office_id");

-- CreateIndex
CREATE UNIQUE INDEX "listing_i18n_listing_id_lang_key" ON "listing_i18n"("listing_id", "lang");

-- CreateIndex
CREATE UNIQUE INDEX "content_i18n_owner_type_owner_id_lang_key" ON "content_i18n"("owner_type", "owner_id", "lang");

-- CreateIndex
CREATE INDEX "media_owner_type_owner_id_idx" ON "media"("owner_type", "owner_id");

-- CreateIndex
CREATE INDEX "media_listing_id_category_sort_idx" ON "media"("listing_id", "category", "sort");

-- CreateIndex
CREATE UNIQUE INDEX "stores_code_key" ON "stores"("code");

-- CreateIndex
CREATE INDEX "visitors_user_id_idx" ON "visitors"("user_id");

-- CreateIndex
CREATE INDEX "scans_visitor_id_scanned_at_idx" ON "scans"("visitor_id", "scanned_at");

-- CreateIndex
CREATE INDEX "scans_store_id_scanned_at_idx" ON "scans"("store_id", "scanned_at");

-- CreateIndex
CREATE INDEX "inquiries_status_created_at_idx" ON "inquiries"("status", "created_at");

-- CreateIndex
CREATE INDEX "inquiries_interpreter_id_idx" ON "inquiries"("interpreter_id");

-- CreateIndex
CREATE INDEX "inquiries_office_id_idx" ON "inquiries"("office_id");

-- CreateIndex
CREATE INDEX "inquiries_store_id_idx" ON "inquiries"("store_id");

-- CreateIndex
CREATE INDEX "inquiries_user_id_idx" ON "inquiries"("user_id");

-- CreateIndex
CREATE INDEX "inquiry_status_history_inquiry_id_at_idx" ON "inquiry_status_history"("inquiry_id", "at");

-- CreateIndex
CREATE INDEX "inquiry_attribution_changes_inquiry_id_at_idx" ON "inquiry_attribution_changes"("inquiry_id", "at");

-- CreateIndex
CREATE INDEX "fee_brackets_property_class_deal_kind_effective_from_idx" ON "fee_brackets"("property_class", "deal_kind", "effective_from");

-- CreateIndex
CREATE INDEX "settings_key_effective_from_idx" ON "settings"("key", "effective_from");

-- CreateIndex
CREATE UNIQUE INDEX "settings_key_effective_from_key" ON "settings"("key", "effective_from");

-- CreateIndex
CREATE UNIQUE INDEX "brokerage_fees_inquiry_id_side_key" ON "brokerage_fees"("inquiry_id", "side");

-- CreateIndex
CREATE UNIQUE INDEX "fee_splits_fee_id_party_key" ON "fee_splits"("fee_id", "party");

-- CreateIndex
CREATE INDEX "incentives_store_id_settle_month_idx" ON "incentives"("store_id", "settle_month");

-- CreateIndex
CREATE UNIQUE INDEX "incentives_inquiry_id_type_key" ON "incentives"("inquiry_id", "type");

-- CreateIndex
CREATE INDEX "orders_seller_type_seller_id_settle_month_idx" ON "orders"("seller_type", "seller_id", "settle_month");

-- CreateIndex
CREATE INDEX "orders_store_id_created_at_idx" ON "orders"("store_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "seller_settlements_seller_type_seller_id_month_key" ON "seller_settlements"("seller_type", "seller_id", "month");

-- CreateIndex
CREATE UNIQUE INDEX "payouts_payee_type_payee_id_month_key" ON "payouts"("payee_type", "payee_id", "month");

-- CreateIndex
CREATE INDEX "shop_items_cat_status_idx" ON "shop_items"("cat", "status");

-- CreateIndex
CREATE UNIQUE INDEX "favorites_user_id_target_type_target_id_key" ON "favorites"("user_id", "target_type", "target_id");

-- CreateIndex
CREATE INDEX "qa_threads_user_id_idx" ON "qa_threads"("user_id");

-- CreateIndex
CREATE INDEX "qa_messages_thread_id_at_idx" ON "qa_messages"("thread_id", "at");

-- CreateIndex
CREATE INDEX "notifications_status_created_at_idx" ON "notifications"("status", "created_at");

-- CreateIndex
CREATE INDEX "notifications_related_type_related_id_idx" ON "notifications"("related_type", "related_id");

-- CreateIndex
CREATE INDEX "page_views_at_idx" ON "page_views"("at");

-- CreateIndex
CREATE INDEX "page_views_store_id_at_idx" ON "page_views"("store_id", "at");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_office_id_fkey" FOREIGN KEY ("office_id") REFERENCES "broker_offices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_agency_id_fkey" FOREIGN KEY ("agency_id") REFERENCES "agencies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_partner_id_fkey" FOREIGN KEY ("partner_id") REFERENCES "partners"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "listings" ADD CONSTRAINT "listings_office_id_fkey" FOREIGN KEY ("office_id") REFERENCES "broker_offices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "listing_i18n" ADD CONSTRAINT "listing_i18n_listing_id_fkey" FOREIGN KEY ("listing_id") REFERENCES "listings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media" ADD CONSTRAINT "media_listing_id_fkey" FOREIGN KEY ("listing_id") REFERENCES "listings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scans" ADD CONSTRAINT "scans_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scans" ADD CONSTRAINT "scans_visitor_id_fkey" FOREIGN KEY ("visitor_id") REFERENCES "visitors"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inquiries" ADD CONSTRAINT "inquiries_office_id_fkey" FOREIGN KEY ("office_id") REFERENCES "broker_offices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inquiries" ADD CONSTRAINT "inquiries_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inquiry_status_history" ADD CONSTRAINT "inquiry_status_history_inquiry_id_fkey" FOREIGN KEY ("inquiry_id") REFERENCES "inquiries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inquiry_attribution_changes" ADD CONSTRAINT "inquiry_attribution_changes_inquiry_id_fkey" FOREIGN KEY ("inquiry_id") REFERENCES "inquiries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brokerage_fees" ADD CONSTRAINT "brokerage_fees_inquiry_id_fkey" FOREIGN KEY ("inquiry_id") REFERENCES "inquiries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_splits" ADD CONSTRAINT "fee_splits_fee_id_fkey" FOREIGN KEY ("fee_id") REFERENCES "brokerage_fees"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "incentives" ADD CONSTRAINT "incentives_store_id_fkey" FOREIGN KEY ("store_id") REFERENCES "stores"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "incentives" ADD CONSTRAINT "incentives_inquiry_id_fkey" FOREIGN KEY ("inquiry_id") REFERENCES "inquiries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "incentives" ADD CONSTRAINT "incentives_payout_id_fkey" FOREIGN KEY ("payout_id") REFERENCES "payouts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_settlement_id_fkey" FOREIGN KEY ("settlement_id") REFERENCES "seller_settlements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seller_settlements" ADD CONSTRAINT "seller_settlements_payout_id_fkey" FOREIGN KEY ("payout_id") REFERENCES "payouts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tours" ADD CONSTRAINT "tours_agency_id_fkey" FOREIGN KEY ("agency_id") REFERENCES "agencies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "travel_products" ADD CONSTRAINT "travel_products_agency_id_fkey" FOREIGN KEY ("agency_id") REFERENCES "agencies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "travel_products" ADD CONSTRAINT "travel_products_tour_id_fkey" FOREIGN KEY ("tour_id") REFERENCES "tours"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qa_messages" ADD CONSTRAINT "qa_messages_thread_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "qa_threads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
