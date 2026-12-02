-- W4 settlement fixes (settlement-auditor findings I/J + owner decision 2026-12-05).
--  1. fee_rule_versions.unresolved_share_to: share of a party type without a resolvable payee → remainder party
--     (REMAINDER_PARTY) or held as UNRESOLVED (HOLD). Existing versions keep HOLD (their behaviour when contracts were
--     snapshotted); new versions default to REMAINDER_PARTY.
--  2. fee_splits.note (UNRESOLVED_TO_PLATFORM).
--  3. DATA: new fee rule version derived from the one in force, unresolved_share_to = REMAINDER_PARTY.
--  4. DB guard: a share can only be put into a payout of the KST month of its contract's payment_completed_at
--     (PAYOUT_MONTH_MISMATCH), and payment_completed_at cannot move out of the month of a payout holding its shares.

CREATE TYPE "UnresolvedShareTo" AS ENUM ('REMAINDER_PARTY', 'HOLD');

-- ADD COLUMN does not fire the immutability trigger; existing (immutable) versions get HOLD = their behaviour.
ALTER TABLE "fee_rule_versions" ADD COLUMN "unresolved_share_to" "UnresolvedShareTo" NOT NULL DEFAULT 'HOLD';
ALTER TABLE "fee_rule_versions" ALTER COLUMN "unresolved_share_to" SET DEFAULT 'REMAINDER_PARTY';

ALTER TABLE "fee_splits" ADD COLUMN "note" TEXT;
ALTER TABLE "fee_splits" ADD CONSTRAINT "fee_splits_note_chk" CHECK ("note" IS NULL OR "note" IN ('UNRESOLVED_TO_PLATFORM'));

-- ── DATA: owner decision 2026-12-05 as a new version (copy of the version in force) ──
DO $$
DECLARE
  cur  "fee_rule_versions"%ROWTYPE;
  vid  text := 'frv_owner_20261205_unresolved';
  vno  int;
BEGIN
  SELECT * INTO cur FROM "fee_rule_versions" WHERE "effective_from" <= (NOW() AT TIME ZONE 'UTC') ORDER BY "effective_from" DESC, "version" DESC LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'w4_settlement_fixes: no fee rule version in force'; END IF;
  SELECT COALESCE(MAX("version"), 0) + 1 INTO vno FROM "fee_rule_versions";

  INSERT INTO "fee_rule_versions" ("id", "version", "effective_from", "changed_by", "reason",
    "rent_monthly_multiplier", "rent_fallback_multiplier", "rent_fallback_threshold", "annual_rent_divisor", "officetel_max_area_m2", "note",
    "rounding_mode", "rounding_unit", "remainder_party_type_id", "unresolved_share_to")
  VALUES (vid, vno, (NOW() AT TIME ZONE 'UTC'), NULL, '사업자 결정 2026-12-05: 받을 사람 없는 몫은 플랫폼 귀속',
    cur."rent_monthly_multiplier", cur."rent_fallback_multiplier", cur."rent_fallback_threshold", cur."annual_rent_divisor", cur."officetel_max_area_m2", cur."note",
    cur."rounding_mode", cur."rounding_unit", cur."remainder_party_type_id", 'REMAINDER_PARTY');

  INSERT INTO "fee_brackets" ("id", "version_id", "property_class", "deal_kind", "min_amount", "max_amount", "rate_bp", "cap_amount", "negotiable", "note")
  SELECT vid || '_' || b."id", vid, b."property_class", b."deal_kind", b."min_amount", b."max_amount", b."rate_bp", b."cap_amount", b."negotiable", b."note"
  FROM "fee_brackets" b WHERE b."version_id" = cur."id";

  INSERT INTO "fee_split_rules" ("id", "version_id", "deal_kind", "payer_side", "party_type_id", "ratio_bp", "sort")
  SELECT vid || '_' || r."id", vid, r."deal_kind", r."payer_side", r."party_type_id", r."ratio_bp", r."sort"
  FROM "fee_split_rules" r WHERE r."version_id" = cur."id";
END $$;

-- ── DB guard: payout month = KST month of the contract's payment_completed_at ──
-- KST = UTC+9 without DST (same constant as src/server/settlement/months.ts); timestamps are stored as UTC.
CREATE OR REPLACE FUNCTION "m15_fee_split_payout_month"() RETURNS trigger AS $$
DECLARE
  pm  text;
  paid timestamp(3);
BEGIN
  IF NEW."payout_id" IS NULL OR (TG_OP = 'UPDATE' AND NEW."payout_id" IS NOT DISTINCT FROM OLD."payout_id") THEN
    RETURN NEW;
  END IF;
  SELECT p."month" INTO pm FROM "payouts" p WHERE p."id" = NEW."payout_id";
  SELECT cs."payment_completed_at" INTO paid
    FROM "brokerage_fees" bf JOIN "contract_submissions" cs ON cs."contract_id" = bf."contract_id"
    WHERE bf."id" = NEW."fee_id";
  IF paid IS NULL OR to_char(paid + interval '9 hours', 'YYYY-MM') IS DISTINCT FROM pm THEN
    RAISE EXCEPTION 'PAYOUT_MONTH_MISMATCH: fee_splits % (payment %) cannot go into payout % of month %', NEW."id", paid, NEW."payout_id", pm
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "fee_splits_payout_month" BEFORE INSERT OR UPDATE OF "payout_id" ON "fee_splits" FOR EACH ROW EXECUTE FUNCTION "m15_fee_split_payout_month"();

CREATE OR REPLACE FUNCTION "m15_submission_payment_payout_month"() RETURNS trigger AS $$
BEGIN
  IF NEW."payment_completed_at" IS NOT DISTINCT FROM OLD."payment_completed_at" OR NEW."contract_id" IS NULL THEN
    RETURN NEW;
  END IF;
  IF EXISTS (
    SELECT 1 FROM "fee_splits" s JOIN "brokerage_fees" bf ON bf."id" = s."fee_id" JOIN "payouts" p ON p."id" = s."payout_id"
    WHERE bf."contract_id" = NEW."contract_id"
      AND (NEW."payment_completed_at" IS NULL OR to_char(NEW."payment_completed_at" + interval '9 hours', 'YYYY-MM') <> p."month")
  ) THEN
    RAISE EXCEPTION 'PAYOUT_MONTH_MISMATCH: contract % has shares in a payout of another month', NEW."contract_id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "contract_submissions_payment_payout_month" BEFORE UPDATE OF "payment_completed_at" ON "contract_submissions" FOR EACH ROW EXECUTE FUNCTION "m15_submission_payment_payout_month"();

-- commerce: same rule for order split lines without a payee (frozen in orders.fee_split_snapshot.unresolvedShareTo)
ALTER TABLE "order_splits" ADD COLUMN "note" TEXT;
ALTER TABLE "order_splits" ADD CONSTRAINT "order_splits_note_chk" CHECK ("note" IS NULL OR "note" IN ('UNRESOLVED_TO_PLATFORM'));
