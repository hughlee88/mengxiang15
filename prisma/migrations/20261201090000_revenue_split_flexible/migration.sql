-- Revenue split made flexible (HANDOFF 3.6 revised 2026-12-01).
--  * party_types: data, not an enum (replaces SplitParty / PayeeType)
--  * fee_rule_versions (+ fee_brackets, fee_split_rules): immutable versions of the real-estate rules
--  * contracts (+ override history): brokerage fees hang off a contract that snapshots the applied version
--  * product_fee_split_versions / fee_split_templates: commerce splits per product, defaults per category
--  * orders: feeSplitVersionId + snapshot + order_splits (replaces platform_fee / vat_on_fee / net_to_seller)
-- Initial values (party types, fee rule v1, templates v1) are inserted below as DATA. Change them through the
-- admin API (new versions); never by editing this file.

-- Guard: settlement tables had no business logic before this migration. If any row exists we refuse to guess
-- a mapping from the old enum columns.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "orders") OR EXISTS (SELECT 1 FROM "payouts") OR EXISTS (SELECT 1 FROM "brokerage_fees")
     OR EXISTS (SELECT 1 FROM "fee_splits") OR EXISTS (SELECT 1 FROM "seller_settlements") THEN
    RAISE EXCEPTION 'revenue_split_flexible: settlement tables are not empty — write a data mapping first';
  END IF;
  IF EXISTS (SELECT 1 FROM "fee_brackets" WHERE "table_version" <> 1) THEN
    RAISE EXCEPTION 'revenue_split_flexible: fee_brackets has table versions other than 1 — map them first';
  END IF;
END $$;

-- CreateEnum
CREATE TYPE "PartyResolver" AS ENUM ('OFFICE', 'ATTRIBUTED_STORE', 'ASSIGNED_INTERPRETER', 'PRODUCT_SUPPLIER', 'PLATFORM', 'MANUAL');

-- CreateEnum
CREATE TYPE "AccountKind" AS ENUM ('OFFICE', 'STORE', 'USER', 'AGENCY', 'PARTNER');

-- CreateEnum
CREATE TYPE "RoundingMode" AS ENUM ('FLOOR', 'ROUND', 'CEIL');

-- CreateEnum
CREATE TYPE "FeeSplitOwnerType" AS ENUM ('SHOP_ITEM', 'TRAVEL_PRODUCT', 'PARTNER');

-- CreateEnum
CREATE TYPE "FeeTemplateCategory" AS ENUM ('SHOP', 'TRAVEL', 'AD');

-- CreateEnum
CREATE TYPE "FeeSplitMode" AS ENUM ('PCT', 'FIXED');

-- DropForeignKey
ALTER TABLE "brokerage_fees" DROP CONSTRAINT "brokerage_fees_inquiry_id_fkey";

-- DropIndex
DROP INDEX "brokerage_fees_inquiry_id_side_key";

-- DropIndex
DROP INDEX "fee_brackets_property_class_deal_kind_effective_from_idx";

-- DropIndex
DROP INDEX "fee_splits_fee_id_party_key";

-- DropIndex
DROP INDEX "payouts_payee_type_payee_id_month_key";

-- AlterTable
ALTER TABLE "brokerage_fees" DROP COLUMN "inquiry_id",
DROP COLUMN "manual",
DROP COLUMN "manual_note",
DROP COLUMN "settings_version",
ADD COLUMN     "contract_id" TEXT NOT NULL;


-- AlterTable
ALTER TABLE "fee_splits" DROP COLUMN "party",
DROP COLUMN "party_id",
DROP COLUMN "ratio_pm",
ADD COLUMN     "account_id" TEXT,
ADD COLUMN     "account_kind" "AccountKind",
ADD COLUMN     "is_remainder" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "party_type_id" TEXT NOT NULL,
ADD COLUMN     "ratio_bp" INTEGER NOT NULL;

-- AlterTable
ALTER TABLE "orders" DROP COLUMN "net_to_seller",
DROP COLUMN "platform_fee",
DROP COLUMN "vat_on_fee",
ADD COLUMN     "fee_split_snapshot" JSONB NOT NULL,
ADD COLUMN     "fee_split_version_id" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "payouts" DROP COLUMN "payee_id",
DROP COLUMN "payee_type",
ADD COLUMN     "account_id" TEXT NOT NULL,
ADD COLUMN     "account_kind" "AccountKind" NOT NULL,
ADD COLUMN     "party_type_id" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "seller_settlements" DROP COLUMN "platform_fee",
DROP COLUMN "vat_on_fee",
ADD COLUMN     "deduction_total" BIGINT NOT NULL,
ADD COLUMN     "deductions" JSONB NOT NULL;

-- DropEnum
DROP TYPE "PayeeType";

-- DropEnum
DROP TYPE "SplitParty";

-- CreateTable
CREATE TABLE "party_types" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name_ko" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "resolver" "PartyResolver" NOT NULL,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "party_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fee_rule_versions" (
    "id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "effective_from" TIMESTAMP(3) NOT NULL,
    "changed_by" TEXT,
    "reason" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rent_monthly_multiplier" INTEGER NOT NULL,
    "rent_fallback_multiplier" INTEGER NOT NULL,
    "rent_fallback_threshold" BIGINT NOT NULL,
    "incentive_consult_amount" BIGINT NOT NULL,
    "incentive_min_guarantee_amount" BIGINT NOT NULL,
    "incentive_pay_consult_only_cases" BOOLEAN NOT NULL,
    "incentive_party_type_id" TEXT NOT NULL,
    "rounding_mode" "RoundingMode" NOT NULL,
    "rounding_unit" INTEGER NOT NULL,
    "remainder_party_type_id" TEXT NOT NULL,

    CONSTRAINT "fee_rule_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fee_split_rules" (
    "id" TEXT NOT NULL,
    "version_id" TEXT NOT NULL,
    "deal_kind" "FeeDealKind" NOT NULL,
    "payer_side" "FeeSide" NOT NULL,
    "party_type_id" TEXT NOT NULL,
    "ratio_bp" INTEGER NOT NULL,
    "sort" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "fee_split_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contracts" (
    "id" TEXT NOT NULL,
    "inquiry_id" TEXT NOT NULL,
    "deal_kind" "FeeDealKind" NOT NULL,
    "contract_amount" BIGINT,
    "deposit" BIGINT,
    "monthly_rent" BIGINT,
    "fee_rule_version_id" TEXT NOT NULL,
    "fee_rule_snapshot" JSONB NOT NULL,
    "override" JSONB,
    "override_reason" TEXT,
    "overridden_by" TEXT,
    "overridden_at" TIMESTAMP(3),
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "contracts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contract_override_history" (
    "id" TEXT NOT NULL,
    "contract_id" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "reason" TEXT NOT NULL,
    "changed_by" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contract_override_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_fee_split_versions" (
    "id" TEXT NOT NULL,
    "owner_type" "FeeSplitOwnerType" NOT NULL,
    "owner_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "effective_from" TIMESTAMP(3) NOT NULL,
    "changed_by" TEXT,
    "reason" TEXT NOT NULL,
    "template_version_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_fee_split_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_fee_split_rows" (
    "id" TEXT NOT NULL,
    "version_id" TEXT NOT NULL,
    "party_type_id" TEXT NOT NULL,
    "account_kind" "AccountKind",
    "account_id" TEXT,
    "mode" "FeeSplitMode" NOT NULL,
    "value_bp" INTEGER,
    "amount_won" BIGINT,
    "sort" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "product_fee_split_rows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fee_split_templates" (
    "id" TEXT NOT NULL,
    "category" "FeeTemplateCategory" NOT NULL,
    "version" INTEGER NOT NULL,
    "effective_from" TIMESTAMP(3) NOT NULL,
    "changed_by" TEXT,
    "reason" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fee_split_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fee_split_template_rows" (
    "id" TEXT NOT NULL,
    "template_id" TEXT NOT NULL,
    "party_type_id" TEXT NOT NULL,
    "account_kind" "AccountKind",
    "account_id" TEXT,
    "mode" "FeeSplitMode" NOT NULL,
    "value_bp" INTEGER,
    "amount_won" BIGINT,
    "sort" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "fee_split_template_rows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_splits" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "party_type_id" TEXT NOT NULL,
    "account_kind" "AccountKind",
    "account_id" TEXT,
    "mode" "FeeSplitMode",
    "base" BIGINT NOT NULL,
    "amount" BIGINT NOT NULL,
    "vat_amount" BIGINT NOT NULL DEFAULT 0,
    "is_supplier_remainder" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "order_splits_pkey" PRIMARY KEY ("id")
);


-- ── Data: party types (HANDOFF 3.6 A-2 initial values) ──
INSERT INTO "party_types" ("id", "code", "name_ko", "active", "sort", "resolver", "created_by", "updated_at") VALUES
  ('pt_broker',      'BROKER',      '공인중개사',             true, 10, 'OFFICE',               NULL, NOW()),
  ('pt_platform',    'PLATFORM',    '플랫폼',                 true, 20, 'PLATFORM',             NULL, NOW()),
  ('pt_store',       'STORE',       'QR매장',                 true, 30, 'ATTRIBUTED_STORE',     NULL, NOW()),
  ('pt_interpreter', 'INTERPRETER', '통역원',                 true, 40, 'ASSIGNED_INTERPRETER', NULL, NOW()),
  ('pt_supplier',    'SUPPLIER',    '판매자·여행사·광고주',   true, 50, 'PRODUCT_SUPPLIER',     NULL, NOW());

-- ── Data: real-estate fee rule version 1 ──
INSERT INTO "fee_rule_versions" ("id", "version", "effective_from", "changed_by", "reason",
  "rent_monthly_multiplier", "rent_fallback_multiplier", "rent_fallback_threshold",
  "incentive_consult_amount", "incentive_min_guarantee_amount", "incentive_pay_consult_only_cases", "incentive_party_type_id",
  "rounding_mode", "rounding_unit", "remainder_party_type_id") VALUES
  ('frv_1', 1, '2026-01-01T00:00:00Z', NULL, 'HANDOFF 3.6 초기값 (2026-12-01 사업자 결정)',
   100, 70, 50000000,
   10000, 10000, true, 'pt_store',
   'FLOOR', 1, 'pt_platform');

INSERT INTO "fee_split_rules" ("id", "version_id", "deal_kind", "payer_side", "party_type_id", "ratio_bp", "sort") VALUES
  ('fsr_1_lt_broker',      'frv_1', 'LEASE', 'TENANT',   'pt_broker',      4000, 10),
  ('fsr_1_lt_platform',    'frv_1', 'LEASE', 'TENANT',   'pt_platform',    4000, 20),
  ('fsr_1_lt_store',       'frv_1', 'LEASE', 'TENANT',   'pt_store',        600, 30),
  ('fsr_1_lt_interpreter', 'frv_1', 'LEASE', 'TENANT',   'pt_interpreter', 1400, 40),
  ('fsr_1_ll_broker',      'frv_1', 'LEASE', 'LANDLORD', 'pt_broker',      6000, 10),
  ('fsr_1_ll_platform',    'frv_1', 'LEASE', 'LANDLORD', 'pt_platform',    4000, 20);
-- SALE (매매): intentionally empty until the operator enters rules (service warns SALE_RULES_MISSING).

-- ── fee_brackets → owned by a fee rule version ──
-- dev-seed rows (note starts with "seed:") are dropped; other table_version=1 rows move to version 1.
DELETE FROM "fee_brackets" WHERE "note" LIKE 'seed:%';
ALTER TABLE "fee_brackets" ADD COLUMN "version_id" TEXT;
UPDATE "fee_brackets" SET "version_id" = 'frv_1';
ALTER TABLE "fee_brackets" ALTER COLUMN "version_id" SET NOT NULL;
ALTER TABLE "fee_brackets" DROP COLUMN "created_at",
DROP COLUMN "created_by",
DROP COLUMN "effective_from",
DROP COLUMN "table_version";

-- EXAMPLE ONLY: 주택 임대차 5천만~1억 0.4%, 한도 30만 원 (HANDOFF 3.6). 조례 확인 필요.
INSERT INTO "fee_brackets" ("id", "version_id", "property_class", "deal_kind", "min_amount", "max_amount", "rate_bp", "cap_amount", "note")
SELECT 'fb_1_housing_lease_5000', 'frv_1', 'HOUSING', 'LEASE', 50000000, 100000000, 40, 300000,
       '예시 — 조례 확인 필요 (제주특별자치도 부동산 중개보수 조례 전체 요율표로 교체할 것)'
WHERE NOT EXISTS (SELECT 1 FROM "fee_brackets" WHERE "version_id" = 'frv_1');

-- ── Data: commerce fee split templates v1 (HANDOFF 3.6 B-3) ──
INSERT INTO "fee_split_templates" ("id", "category", "version", "effective_from", "changed_by", "reason") VALUES
  ('fst_shop_1',   'SHOP',   1, '2026-01-01T00:00:00Z', NULL, 'HANDOFF 3.6 B-3 초기 템플릿: 플랫폼 10%(부가세 별도), QR매장 0%'),
  ('fst_travel_1', 'TRAVEL', 1, '2026-01-01T00:00:00Z', NULL, 'HANDOFF 3.6 B-3 초기 템플릿: 플랫폼 10%(부가세 별도), QR매장 0%'),
  ('fst_ad_1',     'AD',     1, '2026-01-01T00:00:00Z', NULL, 'HANDOFF 3.6 B-3 초기 템플릿: 광고 = 비워 둠');
INSERT INTO "fee_split_template_rows" ("id", "template_id", "party_type_id", "mode", "value_bp", "amount_won", "sort") VALUES
  ('fstr_shop_1_platform',   'fst_shop_1',   'pt_platform', 'PCT', 1000, NULL, 10),
  ('fstr_shop_1_store',      'fst_shop_1',   'pt_store',    'PCT',    0, NULL, 20),
  ('fstr_travel_1_platform', 'fst_travel_1', 'pt_platform', 'PCT', 1000, NULL, 10),
  ('fstr_travel_1_store',    'fst_travel_1', 'pt_store',    'PCT',    0, NULL, 20);

-- ── settings cleanup: revenue-split values now live in fee_rule_versions / templates ──
-- (audit_logs rows referencing these keys are kept.)
DELETE FROM "settings" WHERE "key" IN ('fee.split.tenant', 'fee.split.landlord', 'commerce.platformFee.bp',
  'rent.txAmount', 'incentive.consult.amount', 'incentive.min.amount');
UPDATE "settings" SET "key" = 'tax.vat.bp' WHERE "key" = 'commerce.vat.bp';

-- CreateIndex
CREATE UNIQUE INDEX "party_types_code_key" ON "party_types"("code");

-- CreateIndex
CREATE INDEX "party_types_active_sort_idx" ON "party_types"("active", "sort");

-- CreateIndex
CREATE UNIQUE INDEX "fee_rule_versions_version_key" ON "fee_rule_versions"("version");

-- CreateIndex
CREATE INDEX "fee_rule_versions_effective_from_idx" ON "fee_rule_versions"("effective_from");

-- CreateIndex
CREATE UNIQUE INDEX "fee_split_rules_version_id_deal_kind_payer_side_party_type__key" ON "fee_split_rules"("version_id", "deal_kind", "payer_side", "party_type_id");

-- CreateIndex
CREATE UNIQUE INDEX "contracts_inquiry_id_key" ON "contracts"("inquiry_id");

-- CreateIndex
CREATE INDEX "contracts_fee_rule_version_id_idx" ON "contracts"("fee_rule_version_id");

-- CreateIndex
CREATE INDEX "contract_override_history_contract_id_at_idx" ON "contract_override_history"("contract_id", "at");

-- CreateIndex
CREATE INDEX "product_fee_split_versions_owner_type_owner_id_effective_fr_idx" ON "product_fee_split_versions"("owner_type", "owner_id", "effective_from");

-- CreateIndex
CREATE UNIQUE INDEX "product_fee_split_versions_owner_type_owner_id_version_key" ON "product_fee_split_versions"("owner_type", "owner_id", "version");

-- CreateIndex
CREATE INDEX "product_fee_split_rows_version_id_idx" ON "product_fee_split_rows"("version_id");

-- CreateIndex
CREATE INDEX "fee_split_templates_category_effective_from_idx" ON "fee_split_templates"("category", "effective_from");

-- CreateIndex
CREATE UNIQUE INDEX "fee_split_templates_category_version_key" ON "fee_split_templates"("category", "version");

-- CreateIndex
CREATE INDEX "fee_split_template_rows_template_id_idx" ON "fee_split_template_rows"("template_id");

-- CreateIndex
CREATE INDEX "order_splits_order_id_idx" ON "order_splits"("order_id");

-- CreateIndex
CREATE INDEX "order_splits_party_type_id_account_kind_account_id_idx" ON "order_splits"("party_type_id", "account_kind", "account_id");

-- CreateIndex
CREATE UNIQUE INDEX "brokerage_fees_contract_id_side_key" ON "brokerage_fees"("contract_id", "side");

-- CreateIndex
CREATE INDEX "fee_brackets_version_id_property_class_deal_kind_idx" ON "fee_brackets"("version_id", "property_class", "deal_kind");

-- CreateIndex
CREATE INDEX "fee_splits_fee_id_idx" ON "fee_splits"("fee_id");

-- CreateIndex
CREATE INDEX "fee_splits_party_type_id_account_kind_account_id_idx" ON "fee_splits"("party_type_id", "account_kind", "account_id");

-- CreateIndex
CREATE UNIQUE INDEX "payouts_party_type_id_account_kind_account_id_month_key" ON "payouts"("party_type_id", "account_kind", "account_id", "month");

-- AddForeignKey
ALTER TABLE "fee_rule_versions" ADD CONSTRAINT "fee_rule_versions_incentive_party_type_id_fkey" FOREIGN KEY ("incentive_party_type_id") REFERENCES "party_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_rule_versions" ADD CONSTRAINT "fee_rule_versions_remainder_party_type_id_fkey" FOREIGN KEY ("remainder_party_type_id") REFERENCES "party_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_brackets" ADD CONSTRAINT "fee_brackets_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "fee_rule_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_split_rules" ADD CONSTRAINT "fee_split_rules_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "fee_rule_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_split_rules" ADD CONSTRAINT "fee_split_rules_party_type_id_fkey" FOREIGN KEY ("party_type_id") REFERENCES "party_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_inquiry_id_fkey" FOREIGN KEY ("inquiry_id") REFERENCES "inquiries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_fee_rule_version_id_fkey" FOREIGN KEY ("fee_rule_version_id") REFERENCES "fee_rule_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_override_history" ADD CONSTRAINT "contract_override_history_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "brokerage_fees" ADD CONSTRAINT "brokerage_fees_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_splits" ADD CONSTRAINT "fee_splits_party_type_id_fkey" FOREIGN KEY ("party_type_id") REFERENCES "party_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_fee_split_rows" ADD CONSTRAINT "product_fee_split_rows_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "product_fee_split_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_fee_split_rows" ADD CONSTRAINT "product_fee_split_rows_party_type_id_fkey" FOREIGN KEY ("party_type_id") REFERENCES "party_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_split_template_rows" ADD CONSTRAINT "fee_split_template_rows_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "fee_split_templates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fee_split_template_rows" ADD CONSTRAINT "fee_split_template_rows_party_type_id_fkey" FOREIGN KEY ("party_type_id") REFERENCES "party_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_fee_split_version_id_fkey" FOREIGN KEY ("fee_split_version_id") REFERENCES "product_fee_split_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_splits" ADD CONSTRAINT "order_splits_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_splits" ADD CONSTRAINT "order_splits_party_type_id_fkey" FOREIGN KEY ("party_type_id") REFERENCES "party_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_party_type_id_fkey" FOREIGN KEY ("party_type_id") REFERENCES "party_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── integrity: CHECK constraints (not modelled by Prisma) ──
ALTER TABLE "party_types" ADD CONSTRAINT "party_types_code_format" CHECK ("code" ~ '^[A-Z][A-Z0-9_]{1,39}$');
ALTER TABLE "fee_rule_versions" ADD CONSTRAINT "fee_rule_versions_values_chk" CHECK (
  "version" >= 1 AND "rent_monthly_multiplier" > 0 AND "rent_fallback_multiplier" > 0 AND "rent_fallback_threshold" >= 0
  AND "incentive_consult_amount" >= 0 AND "incentive_min_guarantee_amount" >= 0 AND "rounding_unit" >= 1
  AND length(btrim("reason")) > 0);
ALTER TABLE "fee_brackets" ADD CONSTRAINT "fee_brackets_values_chk" CHECK (
  "min_amount" >= 0 AND ("max_amount" IS NULL OR "max_amount" > "min_amount") AND "rate_bp" BETWEEN 0 AND 10000
  AND ("cap_amount" IS NULL OR "cap_amount" >= 0));
ALTER TABLE "fee_split_rules" ADD CONSTRAINT "fee_split_rules_ratio_chk" CHECK ("ratio_bp" BETWEEN 0 AND 10000);
ALTER TABLE "fee_split_rules" ADD CONSTRAINT "fee_split_rules_side_chk" CHECK (
  ("deal_kind" = 'LEASE' AND "payer_side" IN ('TENANT', 'LANDLORD')) OR ("deal_kind" = 'SALE' AND "payer_side" IN ('BUYER', 'SELLER')));
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_override_reason_chk" CHECK (
  "override" IS NULL OR ("override_reason" IS NOT NULL AND length(btrim("override_reason")) > 0 AND "overridden_by" IS NOT NULL AND "overridden_at" IS NOT NULL));
ALTER TABLE "contract_override_history" ADD CONSTRAINT "contract_override_history_reason_chk" CHECK (length(btrim("reason")) > 0);
ALTER TABLE "product_fee_split_versions" ADD CONSTRAINT "product_fee_split_versions_chk" CHECK ("version" >= 1 AND length(btrim("reason")) > 0);
ALTER TABLE "fee_split_templates" ADD CONSTRAINT "fee_split_templates_chk" CHECK ("version" >= 1 AND length(btrim("reason")) > 0);
ALTER TABLE "product_fee_split_rows" ADD CONSTRAINT "product_fee_split_rows_mode_chk" CHECK (
  ("mode" = 'PCT' AND "value_bp" IS NOT NULL AND "value_bp" BETWEEN 0 AND 10000 AND "amount_won" IS NULL)
  OR ("mode" = 'FIXED' AND "amount_won" IS NOT NULL AND "amount_won" >= 0 AND "value_bp" IS NULL));
ALTER TABLE "fee_split_template_rows" ADD CONSTRAINT "fee_split_template_rows_mode_chk" CHECK (
  ("mode" = 'PCT' AND "value_bp" IS NOT NULL AND "value_bp" BETWEEN 0 AND 10000 AND "amount_won" IS NULL)
  OR ("mode" = 'FIXED' AND "amount_won" IS NOT NULL AND "amount_won" >= 0 AND "value_bp" IS NULL));
ALTER TABLE "fee_splits" ADD CONSTRAINT "fee_splits_ratio_chk" CHECK ("ratio_bp" BETWEEN 0 AND 10000);

-- ── integrity: rule versions are immutable (copy-then-modify creates a new version) ──
CREATE OR REPLACE FUNCTION "m15_reject_mutation"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_VERSION: % rows cannot be % (create a new version instead)', TG_TABLE_NAME, lower(TG_OP)
    USING ERRCODE = 'check_violation';
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "fee_rule_versions_immutable" BEFORE UPDATE OR DELETE ON "fee_rule_versions" FOR EACH ROW EXECUTE FUNCTION "m15_reject_mutation"();
CREATE TRIGGER "fee_brackets_immutable" BEFORE UPDATE OR DELETE ON "fee_brackets" FOR EACH ROW EXECUTE FUNCTION "m15_reject_mutation"();
CREATE TRIGGER "fee_split_rules_immutable" BEFORE UPDATE OR DELETE ON "fee_split_rules" FOR EACH ROW EXECUTE FUNCTION "m15_reject_mutation"();
CREATE TRIGGER "product_fee_split_versions_immutable" BEFORE UPDATE OR DELETE ON "product_fee_split_versions" FOR EACH ROW EXECUTE FUNCTION "m15_reject_mutation"();
CREATE TRIGGER "product_fee_split_rows_immutable" BEFORE UPDATE OR DELETE ON "product_fee_split_rows" FOR EACH ROW EXECUTE FUNCTION "m15_reject_mutation"();
CREATE TRIGGER "fee_split_templates_immutable" BEFORE UPDATE OR DELETE ON "fee_split_templates" FOR EACH ROW EXECUTE FUNCTION "m15_reject_mutation"();
CREATE TRIGGER "fee_split_template_rows_immutable" BEFORE UPDATE OR DELETE ON "fee_split_template_rows" FOR EACH ROW EXECUTE FUNCTION "m15_reject_mutation"();

-- snapshots on contracts / orders never change after insert
CREATE OR REPLACE FUNCTION "m15_freeze_contract_snapshot"() RETURNS trigger AS $$
BEGIN
  IF NEW."fee_rule_version_id" IS DISTINCT FROM OLD."fee_rule_version_id" OR NEW."fee_rule_snapshot" IS DISTINCT FROM OLD."fee_rule_snapshot" THEN
    RAISE EXCEPTION 'IMMUTABLE_SNAPSHOT: contracts.fee_rule_snapshot cannot change (use override + reason)' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "contracts_snapshot_frozen" BEFORE UPDATE ON "contracts" FOR EACH ROW EXECUTE FUNCTION "m15_freeze_contract_snapshot"();

CREATE OR REPLACE FUNCTION "m15_freeze_order_snapshot"() RETURNS trigger AS $$
BEGIN
  IF NEW."fee_split_version_id" IS DISTINCT FROM OLD."fee_split_version_id" OR NEW."fee_split_snapshot" IS DISTINCT FROM OLD."fee_split_snapshot" THEN
    RAISE EXCEPTION 'IMMUTABLE_SNAPSHOT: orders.fee_split_snapshot cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "orders_snapshot_frozen" BEFORE UPDATE ON "orders" FOR EACH ROW EXECUTE FUNCTION "m15_freeze_order_snapshot"();
