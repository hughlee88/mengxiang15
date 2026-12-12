-- Owner decision 2026-12-12 (follow-up): the broker may pay the ad fee (광고료 + VAT) in several parts. One receipt record
-- per payment in ad_fee_receipts; the ad-fee shares (QR store / interpreter) become payable only once the total is paid,
-- settlement month = KST month of the receipt that completed the total (= the latest receipt date once Σ = total).
-- Non-destructive: the single-receipt columns of contract_submissions stay (no longer written); their content is
-- copied into ad_fee_receipts. Derived columns ad_fee_paid_amount / ad_fee_paid_in_full_on are maintained by triggers.

-- ── receipts ──
CREATE TABLE "ad_fee_receipts" (
  "id" TEXT NOT NULL,
  "submission_id" TEXT NOT NULL,
  "received_on" DATE NOT NULL,
  "amount" BIGINT NOT NULL,
  "method" TEXT NOT NULL,
  "reference" TEXT,
  "recorded_by" TEXT NOT NULL,
  "recorded_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ad_fee_receipts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ad_fee_receipts_chk" CHECK ("amount" > 0 AND "method" IN ('TRANSFER', 'CASH', 'OTHER'))
);
CREATE INDEX "ad_fee_receipts_submission_id_received_on_idx" ON "ad_fee_receipts"("submission_id", "received_on");
CREATE INDEX "ad_fee_receipts_received_on_idx" ON "ad_fee_receipts"("received_on");
ALTER TABLE "ad_fee_receipts" ADD CONSTRAINT "ad_fee_receipts_submission_id_fkey" FOREIGN KEY ("submission_id") REFERENCES "contract_submissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── derived payment state on the submission ──
ALTER TABLE "contract_submissions"
  ADD COLUMN "ad_fee_paid_amount" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "ad_fee_paid_in_full_on" DATE;
ALTER TABLE "contract_submissions" ADD CONSTRAINT "contract_submissions_ad_fee_paid_chk" CHECK (
  "ad_fee_paid_amount" >= 0 AND ("ad_fee_paid_in_full_on" IS NULL OR "ad_fee_paid_amount" > 0));
CREATE INDEX "contract_submissions_status_ad_fee_paid_in_full_on_idx" ON "contract_submissions"("status", "ad_fee_paid_in_full_on");

-- confirmed submissions stay frozen, except the payment date and the (derived) ad fee payment state
CREATE OR REPLACE FUNCTION "m15_freeze_confirmed_submission"() RETURNS trigger AS $$
DECLARE
  allowed text[] := ARRAY['payment_completed_at', 'reviewed_by', 'reviewed_at', 'reject_reason', 'updated_at',
    'ad_fee_received_on', 'ad_fee_received_amount', 'ad_fee_received_method', 'ad_fee_received_ref', 'ad_fee_received_by', 'ad_fee_received_at',
    'ad_fee_paid_amount', 'ad_fee_paid_in_full_on'];
BEGIN
  IF OLD."status" = 'CONFIRMED' AND (to_jsonb(NEW) - allowed) IS DISTINCT FROM (to_jsonb(OLD) - allowed) THEN
    RAISE EXCEPTION 'IMMUTABLE_CONFIRMED: contract_submissions % is CONFIRMED; only payment_completed_at / ad fee payments may change', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- amount due of a submission's ad fee (ad fee + VAT of its AD_FEE row); NULL without one
CREATE OR REPLACE FUNCTION "m15_ad_fee_due"(sub_id text) RETURNS bigint AS $$
  SELECT bf."fee_amount" + COALESCE(bf."broker_vat_amount", 0)
    FROM "contract_submissions" cs JOIN "brokerage_fees" bf ON bf."contract_id" = cs."contract_id" AND bf."side" = 'AD_FEE'
    WHERE cs."id" = sub_id
$$ LANGUAGE sql STABLE;

-- recompute the derived payment state of a submission (called from triggers only)
CREATE OR REPLACE FUNCTION "m15_ad_fee_recompute"(sub_id text) RETURNS void AS $$
DECLARE
  paid    bigint;
  last_on date;
  due     bigint;
  full_on date;
BEGIN
  SELECT COALESCE(SUM(r."amount"), 0), MAX(r."received_on") INTO paid, last_on FROM "ad_fee_receipts" r WHERE r."submission_id" = sub_id;
  due := "m15_ad_fee_due"(sub_id);
  IF paid > 0 AND (due IS NULL OR paid > due) THEN
    RAISE EXCEPTION 'AD_FEE_OVERPAID: contract_submissions % receipts % exceed the ad fee due %', sub_id, paid, due USING ERRCODE = 'check_violation';
  END IF;
  full_on := CASE WHEN paid > 0 AND paid = due THEN last_on ELSE NULL END;
  UPDATE "contract_submissions" SET "ad_fee_paid_amount" = paid, "ad_fee_paid_in_full_on" = full_on
    WHERE "id" = sub_id AND ("ad_fee_paid_amount" IS DISTINCT FROM paid OR "ad_fee_paid_in_full_on" IS DISTINCT FROM full_on);
END $$ LANGUAGE plpgsql;

-- receipts: only on confirmed ad-fee submissions, Σ ≤ due; never updated; deleted only while no ad-fee share is in a payout
CREATE OR REPLACE FUNCTION "m15_ad_fee_receipt_guard"() RETURNS trigger AS $$
DECLARE
  sub "contract_submissions"%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'IMMUTABLE_AD_FEE_RECEIPT: ad_fee_receipts % cannot be changed (delete it and record a new one)', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO sub FROM "contract_submissions" WHERE "id" = (CASE WHEN TG_OP = 'DELETE' THEN OLD."submission_id" ELSE NEW."submission_id" END) FOR UPDATE;
  IF TG_OP = 'DELETE' THEN
    IF sub."contract_id" IS NOT NULL AND EXISTS (
      SELECT 1 FROM "fee_splits" s JOIN "brokerage_fees" bf ON bf."id" = s."fee_id"
      WHERE bf."contract_id" = sub."contract_id" AND bf."side" = 'AD_FEE' AND s."payout_id" IS NOT NULL
    ) THEN
      RAISE EXCEPTION 'PAYOUT_LOCKED: contract % has ad-fee shares in a payout', sub."contract_id" USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF sub."status" IS DISTINCT FROM 'CONFIRMED' OR sub."contract_id" IS NULL OR sub."ad_fee_amount" IS NULL OR "m15_ad_fee_due"(sub."id") IS NULL THEN
    RAISE EXCEPTION 'AD_FEE_NOT_RECEIVABLE: contract_submissions % is not a confirmed ad-fee contract', NEW."submission_id" USING ERRCODE = 'check_violation';
  END IF;
  IF (SELECT COALESCE(SUM("amount"), 0) FROM "ad_fee_receipts" WHERE "submission_id" = sub."id") + NEW."amount" > "m15_ad_fee_due"(sub."id") THEN
    RAISE EXCEPTION 'AD_FEE_OVERPAID: receipts of contract_submissions % would exceed the ad fee due', sub."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "ad_fee_receipts_guard" BEFORE INSERT OR UPDATE OR DELETE ON "ad_fee_receipts"
  FOR EACH ROW EXECUTE FUNCTION "m15_ad_fee_receipt_guard"();

CREATE OR REPLACE FUNCTION "m15_ad_fee_receipt_recompute"() RETURNS trigger AS $$
BEGIN
  PERFORM "m15_ad_fee_recompute"(CASE WHEN TG_OP = 'DELETE' THEN OLD."submission_id" ELSE NEW."submission_id" END);
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "ad_fee_receipts_recompute" AFTER INSERT OR DELETE ON "ad_fee_receipts"
  FOR EACH ROW EXECUTE FUNCTION "m15_ad_fee_receipt_recompute"();

-- a (re)built AD_FEE row re-derives the payment state; an ad fee + VAT below what was already received is refused
CREATE OR REPLACE FUNCTION "m15_ad_fee_row_recompute"() RETURNS trigger AS $$
DECLARE
  sid text;
BEGIN
  IF NEW."side" <> 'AD_FEE' THEN RETURN NULL; END IF;
  SELECT cs."id" INTO sid FROM "contract_submissions" cs WHERE cs."contract_id" = NEW."contract_id";
  IF sid IS NOT NULL AND EXISTS (SELECT 1 FROM "ad_fee_receipts" WHERE "submission_id" = sid) THEN
    PERFORM "m15_ad_fee_recompute"(sid);
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "brokerage_fees_ad_fee_recompute" AFTER INSERT OR UPDATE OF "fee_amount", "broker_vat_amount", "side", "contract_id" ON "brokerage_fees"
  FOR EACH ROW EXECUTE FUNCTION "m15_ad_fee_row_recompute"();

-- the derived columns are written by the triggers above only (trigger depth ≥ 2), never directly
CREATE OR REPLACE FUNCTION "m15_submission_ad_fee_derived"() RETURNS trigger AS $$
BEGIN
  IF (NEW."ad_fee_paid_amount" IS DISTINCT FROM OLD."ad_fee_paid_amount" OR NEW."ad_fee_paid_in_full_on" IS DISTINCT FROM OLD."ad_fee_paid_in_full_on")
     AND pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'AD_FEE_DERIVED: contract_submissions.ad_fee_paid_* are derived from ad_fee_receipts' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "contract_submissions_ad_fee_derived" BEFORE UPDATE OF "ad_fee_paid_amount", "ad_fee_paid_in_full_on" ON "contract_submissions"
  FOR EACH ROW EXECUTE FUNCTION "m15_submission_ad_fee_derived"();

-- the ad fee and its payment state are fixed once an ad-fee share of the contract is in a payout. Exception: carrying a
-- legacy single receipt over (derived state := that receipt) — the settlement date does not change.
CREATE OR REPLACE FUNCTION "m15_submission_ad_fee_payout_lock"() RETURNS trigger AS $$
BEGIN
  IF NEW."contract_id" IS NULL OR (
    NEW."ad_fee_amount" IS NOT DISTINCT FROM OLD."ad_fee_amount" AND NEW."ad_fee_received_on" IS NOT DISTINCT FROM OLD."ad_fee_received_on"
    AND NEW."ad_fee_received_amount" IS NOT DISTINCT FROM OLD."ad_fee_received_amount"
    AND NEW."ad_fee_paid_amount" IS NOT DISTINCT FROM OLD."ad_fee_paid_amount" AND NEW."ad_fee_paid_in_full_on" IS NOT DISTINCT FROM OLD."ad_fee_paid_in_full_on") THEN
    RETURN NEW;
  END IF;
  IF OLD."ad_fee_paid_in_full_on" IS NULL AND OLD."ad_fee_received_on" IS NOT NULL
     AND NEW."ad_fee_paid_in_full_on" IS NOT DISTINCT FROM OLD."ad_fee_received_on" AND NEW."ad_fee_paid_amount" IS NOT DISTINCT FROM OLD."ad_fee_received_amount"
     AND NEW."ad_fee_amount" IS NOT DISTINCT FROM OLD."ad_fee_amount" AND NEW."ad_fee_received_on" IS NOT DISTINCT FROM OLD."ad_fee_received_on"
     AND NEW."ad_fee_received_amount" IS NOT DISTINCT FROM OLD."ad_fee_received_amount" THEN
    RETURN NEW;
  END IF;
  IF EXISTS (
    SELECT 1 FROM "fee_splits" s JOIN "brokerage_fees" bf ON bf."id" = s."fee_id"
    WHERE bf."contract_id" = NEW."contract_id" AND bf."side" = 'AD_FEE' AND s."payout_id" IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'PAYOUT_LOCKED: contract % has ad-fee shares in a payout', NEW."contract_id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "contract_submissions_ad_fee_payout_lock" ON "contract_submissions";
CREATE TRIGGER "contract_submissions_ad_fee_payout_lock"
  BEFORE UPDATE OF "ad_fee_amount", "ad_fee_received_on", "ad_fee_received_amount", "ad_fee_paid_amount", "ad_fee_paid_in_full_on" ON "contract_submissions"
  FOR EACH ROW EXECUTE FUNCTION "m15_submission_ad_fee_payout_lock"();

-- payout month = settlement month of the share. AD_FEE: month of ad_fee_paid_in_full_on (a KST date); legacy: KST month
-- of payment_completed_at.
CREATE OR REPLACE FUNCTION "m15_fee_split_payout_month"() RETURNS trigger AS $$
DECLARE
  pm   text;
  side text;
  paid timestamp(3);
  recv date;
  sm   text;
BEGIN
  IF NEW."payout_id" IS NULL OR (TG_OP = 'UPDATE' AND NEW."payout_id" IS NOT DISTINCT FROM OLD."payout_id") THEN
    RETURN NEW;
  END IF;
  SELECT p."month" INTO pm FROM "payouts" p WHERE p."id" = NEW."payout_id";
  SELECT bf."side"::text, cs."payment_completed_at", cs."ad_fee_paid_in_full_on" INTO side, paid, recv
    FROM "brokerage_fees" bf JOIN "contract_submissions" cs ON cs."contract_id" = bf."contract_id"
    WHERE bf."id" = NEW."fee_id";
  IF side = 'AD_FEE' THEN
    sm := CASE WHEN recv IS NULL THEN NULL ELSE to_char(recv, 'YYYY-MM') END;
  ELSE
    sm := CASE WHEN paid IS NULL THEN NULL ELSE to_char(paid + interval '9 hours', 'YYYY-MM') END;
  END IF;
  IF sm IS NULL OR sm IS DISTINCT FROM pm THEN
    RAISE EXCEPTION 'PAYOUT_MONTH_MISMATCH: fee_splits % (side %, payment %, ad fee paid in full %) cannot go into payout % of month %', NEW."id", side, paid, recv, NEW."payout_id", pm
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- ── carry the legacy single receipts over (idempotent; also callable later for a row restored from a backup) ──
CREATE OR REPLACE FUNCTION "m15_ad_fee_carry_legacy_receipts"() RETURNS integer AS $$
DECLARE
  n integer;
BEGIN
  INSERT INTO "ad_fee_receipts" ("id", "submission_id", "received_on", "amount", "method", "reference", "recorded_by", "recorded_at")
  SELECT 'afr_legacy_' || cs."id", cs."id", cs."ad_fee_received_on", cs."ad_fee_received_amount", cs."ad_fee_received_method", cs."ad_fee_received_ref",
         cs."ad_fee_received_by", cs."ad_fee_received_at"
    FROM "contract_submissions" cs
    WHERE cs."ad_fee_received_on" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "ad_fee_receipts" r WHERE r."submission_id" = cs."id")
    ORDER BY cs."id";
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$ LANGUAGE plpgsql;
SELECT "m15_ad_fee_carry_legacy_receipts"();
