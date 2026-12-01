-- QR store incentive simplified (owner decision 2026-12-01, HANDOFF 2.3 / 3.6 A-4 / 4장 1번):
--  * the consult advance (10,000원), the minimum guarantee and "pay consult-only cases" are REMOVED.
--  * the QR store receives only its share of the 배분 규칙표 (fee_split_rules row of the party type whose resolver is
--    ATTRIBUTED_STORE) once the contract is ADMIN-confirmed AND payment is completed (inquiries.paid_at).
--  * `incentive_party_type_id` was only the pointer "which split row is the incentive base" — redundant now that the
--    store share IS a split row. Dropped with its warning (INCENTIVE_PARTY_NOT_IN_SPLITS).
--  * the store-specific `incentives` table is dropped: the store share is a `fee_splits` row like every other party,
--    and fee_splits gets `payout_id` so any party's share (broker, store, interpreter, …) links to its monthly payout.
-- fee_rule_versions rows stay immutable (row triggers); dropping columns is DDL and does not fire them.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "incentives") THEN
    RAISE EXCEPTION 'qr_incentive_simplify: incentives is not empty — map those rows to fee_splits/payouts first';
  END IF;
END $$;

-- DropForeignKey
ALTER TABLE "fee_rule_versions" DROP CONSTRAINT "fee_rule_versions_incentive_party_type_id_fkey";
ALTER TABLE "incentives" DROP CONSTRAINT "incentives_inquiry_id_fkey";
ALTER TABLE "incentives" DROP CONSTRAINT "incentives_payout_id_fkey";
ALTER TABLE "incentives" DROP CONSTRAINT "incentives_store_id_fkey";

-- the values CHECK references the dropped columns → recreate it without them
ALTER TABLE "fee_rule_versions" DROP CONSTRAINT "fee_rule_versions_values_chk";

-- AlterTable
ALTER TABLE "fee_rule_versions" DROP COLUMN "incentive_consult_amount",
DROP COLUMN "incentive_min_guarantee_amount",
DROP COLUMN "incentive_party_type_id",
DROP COLUMN "incentive_pay_consult_only_cases";

ALTER TABLE "fee_rule_versions" ADD CONSTRAINT "fee_rule_versions_values_chk" CHECK (
  "version" >= 1 AND "rent_monthly_multiplier" > 0 AND "rent_fallback_multiplier" > 0 AND "rent_fallback_threshold" >= 0
  AND "rounding_unit" >= 1 AND length(btrim("reason")) > 0);

-- AlterTable
ALTER TABLE "fee_splits" ADD COLUMN "payout_id" TEXT;

-- DropTable
DROP TABLE "incentives";

-- DropEnum
DROP TYPE "IncentiveStatus";
DROP TYPE "IncentiveType";

-- CreateIndex
CREATE INDEX "fee_splits_payout_id_idx" ON "fee_splits"("payout_id");

-- AddForeignKey
ALTER TABLE "fee_splits" ADD CONSTRAINT "fee_splits_payout_id_fkey" FOREIGN KEY ("payout_id") REFERENCES "payouts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
