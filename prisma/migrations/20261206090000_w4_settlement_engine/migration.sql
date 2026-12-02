-- W4 settlement engine (HANDOFF 2.3 / 3.6, owner data 2026-12-05):
--  * fee_rule_versions: annual_rent_divisor (연세 → 월세 환산 제수), officetel_max_area_m2 (default suggestion only), note
--  * fee_brackets.negotiable (협의 이내: rate is a maximum, the contract carries the agreed rate)
--  * contract_submissions: annual_rent (연세), officetel_qualified, agreed_rate_bp, fee_collected_from, broker_vat_included
--  * contracts: annual_rent + fee_inputs (frozen at confirm)
--  * brokerage_fees: calculation detail + broker VAT (display only, never split)
--  * settlement_closings + payouts.seq / closing_id (monthly closing; reopen keeps PAID payouts)
--  * DB locks: shares in a payout and PAID payouts cannot change
--  * DATA: fee rule version (max+1) = owner's brokerage rate sheet 2026-12-05, effective at migration time.
--    Version 1 stays as history. Split rules are copied from the version in force (SALE stays as it is — the operator
--    enters SALE rules on the settings screen).
-- fee_rule_versions / fee_brackets rows stay immutable (row triggers); ADD COLUMN is DDL and does not fire them.

-- CreateEnum
CREATE TYPE "FeeCollectedFrom" AS ENUM ('TENANT', 'LANDLORD', 'BUYER', 'SELLER', 'BOTH');

-- CreateEnum
CREATE TYPE "FeeCalcStatus" AS ENUM ('OK', 'RULES_MISSING', 'BRACKET_MISSING');

-- CreateEnum
CREATE TYPE "FeeSource" AS ENUM ('RULES', 'OVERRIDE');

-- DropIndex
DROP INDEX "payouts_party_type_id_account_kind_account_id_month_key";

-- AlterTable
ALTER TABLE "brokerage_fees" ADD COLUMN     "agreed_rate_bp" INTEGER,
ADD COLUMN     "broker_vat_amount" BIGINT,
ADD COLUMN     "cap_applied" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "explanation" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "max_rate_bp" INTEGER,
ADD COLUMN     "negotiable" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "property_class" "FeePropertyClass",
ADD COLUMN     "source" "FeeSource" NOT NULL DEFAULT 'RULES',
ADD COLUMN     "status" "FeeCalcStatus" NOT NULL DEFAULT 'OK';

-- AlterTable
ALTER TABLE "contract_submissions" ADD COLUMN     "agreed_rate_bp" JSONB,
ADD COLUMN     "annual_rent" BIGINT,
ADD COLUMN     "broker_vat_included" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "fee_collected_from" "FeeCollectedFrom" NOT NULL DEFAULT 'BOTH',
ADD COLUMN     "officetel_qualified" BOOLEAN;

-- AlterTable
ALTER TABLE "contracts" ADD COLUMN     "annual_rent" BIGINT,
ADD COLUMN     "fee_inputs" JSONB;

-- AlterTable
ALTER TABLE "fee_brackets" ADD COLUMN     "negotiable" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "fee_rule_versions" ADD COLUMN     "annual_rent_divisor" INTEGER NOT NULL DEFAULT 12,
ADD COLUMN     "note" TEXT,
ADD COLUMN     "officetel_max_area_m2" INTEGER;

-- AlterTable
ALTER TABLE "payouts" ADD COLUMN     "closing_id" TEXT,
ADD COLUMN     "seq" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "settlement_closings" (
    "id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "closed_at" TIMESTAMP(3) NOT NULL,
    "closed_by" TEXT NOT NULL,
    "reopen_count" INTEGER NOT NULL DEFAULT 0,
    "last_reopen_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "settlement_closings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "settlement_closings_month_key" ON "settlement_closings"("month");

-- CreateIndex
CREATE INDEX "payouts_month_idx" ON "payouts"("month");

-- CreateIndex
CREATE UNIQUE INDEX "payouts_party_type_id_account_kind_account_id_month_seq_key" ON "payouts"("party_type_id", "account_kind", "account_id", "month", "seq");

-- AddForeignKey
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_closing_id_fkey" FOREIGN KEY ("closing_id") REFERENCES "settlement_closings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── integrity ──
ALTER TABLE "fee_rule_versions" ADD CONSTRAINT "fee_rule_versions_w4_chk" CHECK (
  "annual_rent_divisor" > 0 AND ("officetel_max_area_m2" IS NULL OR "officetel_max_area_m2" > 0));
ALTER TABLE "contract_submissions" ADD CONSTRAINT "contract_submissions_w4_chk" CHECK (
  ("annual_rent" IS NULL OR "annual_rent" >= 0)
  AND ("annual_rent" IS NULL OR "monthly_rent" IS NULL)
  AND ("deal_kind" <> 'SALE' OR "annual_rent" IS NULL)
  AND ("deal_kind" <> 'LEASE' OR "fee_collected_from" IN ('TENANT', 'LANDLORD', 'BOTH'))
  AND ("deal_kind" <> 'SALE' OR "fee_collected_from" IN ('BUYER', 'SELLER', 'BOTH')));
ALTER TABLE "brokerage_fees" ADD CONSTRAINT "brokerage_fees_values_chk" CHECK (
  "transaction_amount" >= 0 AND "fee_amount" >= 0 AND ("broker_vat_amount" IS NULL OR "broker_vat_amount" >= 0)
  AND ("rate_applied_bp" IS NULL OR "rate_applied_bp" BETWEEN 0 AND 10000)
  AND ("max_rate_bp" IS NULL OR "max_rate_bp" BETWEEN 0 AND 10000)
  AND ("agreed_rate_bp" IS NULL OR "agreed_rate_bp" BETWEEN 0 AND 10000));
ALTER TABLE "fee_splits" ADD CONSTRAINT "fee_splits_amount_chk" CHECK ("amount" >= 0);
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_values_chk" CHECK (
  "seq" >= 1 AND "total" >= 0 AND "month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
  AND ("status" <> 'PAID' OR ("paid_at" IS NOT NULL AND "paid_by" IS NOT NULL)));
ALTER TABLE "settlement_closings" ADD CONSTRAINT "settlement_closings_month_chk" CHECK ("month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');

-- ── contracts: fee inputs / annual rent frozen with the snapshot ──
CREATE OR REPLACE FUNCTION "m15_freeze_contract_snapshot"() RETURNS trigger AS $$
BEGIN
  IF NEW."fee_rule_version_id" IS DISTINCT FROM OLD."fee_rule_version_id" OR NEW."fee_rule_snapshot" IS DISTINCT FROM OLD."fee_rule_snapshot"
     OR NEW."fee_inputs" IS DISTINCT FROM OLD."fee_inputs" OR NEW."annual_rent" IS DISTINCT FROM OLD."annual_rent" THEN
    RAISE EXCEPTION 'IMMUTABLE_SNAPSHOT: contracts.fee_rule_snapshot / fee_inputs cannot change (use override + reason)' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- ── payout lock: a share in a payout cannot change; it may only be detached while the payout is still PENDING ──
CREATE OR REPLACE FUNCTION "m15_fee_split_payout_lock"() RETURNS trigger AS $$
DECLARE st text;
BEGIN
  IF OLD."payout_id" IS NULL THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  SELECT "status"::text INTO st FROM "payouts" WHERE "id" = OLD."payout_id";
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'PAYOUT_LOCKED: fee_splits % is in payout %', OLD."id", OLD."payout_id" USING ERRCODE = 'check_violation';
  END IF;
  IF (to_jsonb(NEW) - 'payout_id') IS DISTINCT FROM (to_jsonb(OLD) - 'payout_id')
     OR (NEW."payout_id" IS DISTINCT FROM OLD."payout_id" AND (NEW."payout_id" IS NOT NULL OR st = 'PAID')) THEN
    RAISE EXCEPTION 'PAYOUT_LOCKED: fee_splits % is in payout % (%)', OLD."id", OLD."payout_id", st USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "fee_splits_payout_lock" BEFORE UPDATE OR DELETE ON "fee_splits" FOR EACH ROW EXECUTE FUNCTION "m15_fee_split_payout_lock"();

CREATE OR REPLACE FUNCTION "m15_brokerage_fee_payout_lock"() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "fee_splits" s WHERE s."fee_id" = OLD."id" AND s."payout_id" IS NOT NULL) THEN
    RAISE EXCEPTION 'PAYOUT_LOCKED: brokerage_fees % has shares in a payout', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "brokerage_fees_payout_lock" BEFORE UPDATE OR DELETE ON "brokerage_fees" FOR EACH ROW EXECUTE FUNCTION "m15_brokerage_fee_payout_lock"();

-- a PAID payout is final
CREATE OR REPLACE FUNCTION "m15_payout_paid_frozen"() RETURNS trigger AS $$
BEGIN
  IF OLD."status" = 'PAID' THEN
    RAISE EXCEPTION 'PAYOUT_LOCKED: payout % is PAID', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "payouts_paid_frozen" BEFORE UPDATE OR DELETE ON "payouts" FOR EACH ROW EXECUTE FUNCTION "m15_payout_paid_frozen"();

-- ── DATA: owner's brokerage rate sheet (2026-12-05) as a new fee rule version ──
-- Rates are 상한요율 (bp), caps 한도액 (원). negotiable = '협의(이내)'.
DO $$
DECLARE
  cur  "fee_rule_versions"%ROWTYPE;
  vid  text := 'frv_owner_20261205';
  vno  int;
BEGIN
  SELECT * INTO cur FROM "fee_rule_versions" WHERE "effective_from" <= (NOW() AT TIME ZONE 'UTC') ORDER BY "effective_from" DESC, "version" DESC LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'w4_settlement_engine: no fee rule version in force'; END IF;
  SELECT COALESCE(MAX("version"), 0) + 1 INTO vno FROM "fee_rule_versions";

  INSERT INTO "fee_rule_versions" ("id", "version", "effective_from", "changed_by", "reason",
    "rent_monthly_multiplier", "rent_fallback_multiplier", "rent_fallback_threshold", "annual_rent_divisor", "officetel_max_area_m2", "note",
    "rounding_mode", "rounding_unit", "remainder_party_type_id")
  VALUES (vid, vno, (NOW() AT TIME ZONE 'UTC'), NULL, '사업자 제공 중개보수 요율표 (2026-12-05): 주택·오피스텔·그 외, 매매·교환 / 임대차 등',
    100, 70, 50000000, 12, 85,
    '제주특별자치도 조례 원문 대조 필요 — 사업자가 중개업소 웹사이트 요율표를 옮긴 자료. 요율은 상한요율, 협의(이내) 구간은 계약서에 합의 요율 입력.',
    cur."rounding_mode", cur."rounding_unit", cur."remainder_party_type_id");

  INSERT INTO "fee_brackets" ("id", "version_id", "property_class", "deal_kind", "min_amount", "max_amount", "rate_bp", "cap_amount", "negotiable", "note") VALUES
    (vid || '_hs_1', vid, 'HOUSING',   'SALE',          0,  50000000, 60, 250000, false, '주택 매매·교환 5천만 원 미만'),
    (vid || '_hs_2', vid, 'HOUSING',   'SALE',   50000000, 200000000, 50, 800000, false, '주택 매매·교환 5천만~2억 원 미만'),
    (vid || '_hs_3', vid, 'HOUSING',   'SALE',  200000000, 600000000, 40,   NULL, false, '주택 매매·교환 2억~6억 원 미만'),
    (vid || '_hs_4', vid, 'HOUSING',   'SALE',  600000000, 900000000, 50,   NULL, false, '주택 매매·교환 6억~9억 원 미만'),
    (vid || '_hs_5', vid, 'HOUSING',   'SALE',  900000000,      NULL, 90,   NULL, true,  '주택 매매·교환 9억 원 이상 — 0.9% 이내 협의'),
    (vid || '_hl_1', vid, 'HOUSING',   'LEASE',         0,  50000000, 50, 200000, false, '주택 임대차 5천만 원 미만'),
    (vid || '_hl_2', vid, 'HOUSING',   'LEASE',  50000000, 100000000, 40, 300000, false, '주택 임대차 5천만~1억 원 미만'),
    (vid || '_hl_3', vid, 'HOUSING',   'LEASE', 100000000, 300000000, 30,   NULL, false, '주택 임대차 1억~3억 원 미만'),
    (vid || '_hl_4', vid, 'HOUSING',   'LEASE', 300000000, 600000000, 40,   NULL, false, '주택 임대차 3억~6억 원 미만'),
    (vid || '_hl_5', vid, 'HOUSING',   'LEASE', 600000000,      NULL, 80,   NULL, true,  '주택 임대차 6억 원 이상 — 0.8% 이내 협의'),
    (vid || '_os_1', vid, 'OFFICETEL', 'SALE',          0,      NULL, 50,   NULL, false, '오피스텔(전용 85㎡ 이하, 입식부엌·화장실·목욕시설) 매매·교환'),
    (vid || '_ol_1', vid, 'OFFICETEL', 'LEASE',         0,      NULL, 40,   NULL, false, '오피스텔(전용 85㎡ 이하, 입식부엌·화장실·목욕시설) 임대차'),
    (vid || '_xs_1', vid, 'OTHER',     'SALE',          0,      NULL, 90,   NULL, true,  '토지·상가·그 외 오피스텔 매매·교환 — 0.9% 이내 협의'),
    (vid || '_xl_1', vid, 'OTHER',     'LEASE',         0,      NULL, 90,   NULL, true,  '토지·상가·그 외 오피스텔 임대차 — 0.9% 이내 협의');

  INSERT INTO "fee_split_rules" ("id", "version_id", "deal_kind", "payer_side", "party_type_id", "ratio_bp", "sort")
  SELECT vid || '_' || r."id", vid, r."deal_kind", r."payer_side", r."party_type_id", r."ratio_bp", r."sort"
  FROM "fee_split_rules" r WHERE r."version_id" = cur."id";
END $$;
