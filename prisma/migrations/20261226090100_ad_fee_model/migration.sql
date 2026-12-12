-- Owner decision 2026-12-12: brokers settle the brokerage fee with the customer themselves (the app's fee is a reference
-- only) and pay the platform an advertising fee (광고료, VAT on top). The platform splits the ad fee (VAT excluded):
-- QR store 8% / interpreter 12% / platform the rest (setting realestate.adFee.splitBp, versioned). Ad-fee shares become
-- payable when ADMIN records the ad fee as received; their settlement month = month of the receipt date.
-- Non-destructive: only new nullable columns / a defaulted flag / guards; legacy contracts keep their rows and rules.

-- ── contract submissions: ad fee + receipt record ──
ALTER TABLE "contract_submissions"
  ADD COLUMN "ad_fee_amount" BIGINT,
  ADD COLUMN "ad_fee_received_on" DATE,
  ADD COLUMN "ad_fee_received_amount" BIGINT,
  ADD COLUMN "ad_fee_received_method" TEXT,
  ADD COLUMN "ad_fee_received_ref" TEXT,
  ADD COLUMN "ad_fee_received_by" TEXT,
  ADD COLUMN "ad_fee_received_at" TIMESTAMP(3);
ALTER TABLE "contract_submissions" ADD CONSTRAINT "contract_submissions_ad_fee_chk" CHECK (
  ("ad_fee_amount" IS NULL OR "ad_fee_amount" > 0)
  AND ("ad_fee_received_amount" IS NULL OR "ad_fee_received_amount" > 0)
  -- a receipt record is all or nothing, and only on a submission with an ad fee
  AND (("ad_fee_received_on" IS NULL AND "ad_fee_received_amount" IS NULL AND "ad_fee_received_method" IS NULL AND "ad_fee_received_by" IS NULL AND "ad_fee_received_at" IS NULL)
    OR ("ad_fee_received_on" IS NOT NULL AND "ad_fee_received_amount" IS NOT NULL AND "ad_fee_received_method" IS NOT NULL AND "ad_fee_received_by" IS NOT NULL AND "ad_fee_received_at" IS NOT NULL AND "ad_fee_amount" IS NOT NULL)));
CREATE INDEX "contract_submissions_status_ad_fee_received_on_idx" ON "contract_submissions"("status", "ad_fee_received_on");

-- ── brokerage fees: reference rows (참고용 중개보수, never split) ──
ALTER TABLE "brokerage_fees" ADD COLUMN "reference" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "brokerage_fees" ADD CONSTRAINT "brokerage_fees_reference_chk" CHECK (NOT ("reference" AND "side" = 'AD_FEE'));

-- a reference row never has shares
CREATE OR REPLACE FUNCTION "m15_fee_split_not_reference"() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "brokerage_fees" bf WHERE bf."id" = NEW."fee_id" AND bf."reference") THEN
    RAISE EXCEPTION 'REFERENCE_FEE_NOT_SPLIT: brokerage_fees % is a reference fee', NEW."fee_id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "fee_splits_not_reference" BEFORE INSERT OR UPDATE OF "fee_id" ON "fee_splits" FOR EACH ROW EXECUTE FUNCTION "m15_fee_split_not_reference"();

-- ── DB guard: payout month = settlement month of the share ──
-- AD_FEE shares: month of contract_submissions.ad_fee_received_on (a KST calendar date); other shares (legacy): KST month
-- of payment_completed_at (KST = UTC+9 without DST, as in src/server/settlement/months.ts).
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
  SELECT bf."side"::text, cs."payment_completed_at", cs."ad_fee_received_on" INTO side, paid, recv
    FROM "brokerage_fees" bf JOIN "contract_submissions" cs ON cs."contract_id" = bf."contract_id"
    WHERE bf."id" = NEW."fee_id";
  IF side = 'AD_FEE' THEN
    sm := CASE WHEN recv IS NULL THEN NULL ELSE to_char(recv, 'YYYY-MM') END;
  ELSE
    sm := CASE WHEN paid IS NULL THEN NULL ELSE to_char(paid + interval '9 hours', 'YYYY-MM') END;
  END IF;
  IF sm IS NULL OR sm IS DISTINCT FROM pm THEN
    RAISE EXCEPTION 'PAYOUT_MONTH_MISMATCH: fee_splits % (side %, payment %, ad fee received %) cannot go into payout % of month %', NEW."id", side, paid, recv, NEW."payout_id", pm
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- payment_completed_at only matters for legacy (non-AD_FEE) shares
CREATE OR REPLACE FUNCTION "m15_submission_payment_payout_month"() RETURNS trigger AS $$
BEGIN
  IF NEW."payment_completed_at" IS NOT DISTINCT FROM OLD."payment_completed_at" OR NEW."contract_id" IS NULL THEN
    RETURN NEW;
  END IF;
  IF EXISTS (
    SELECT 1 FROM "fee_splits" s JOIN "brokerage_fees" bf ON bf."id" = s."fee_id" JOIN "payouts" p ON p."id" = s."payout_id"
    WHERE bf."contract_id" = NEW."contract_id" AND bf."side" <> 'AD_FEE'
      AND (NEW."payment_completed_at" IS NULL OR to_char(NEW."payment_completed_at" + interval '9 hours', 'YYYY-MM') <> p."month")
  ) THEN
    RAISE EXCEPTION 'PAYOUT_MONTH_MISMATCH: contract % has shares in a payout of another month', NEW."contract_id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- the ad fee and its receipt record are fixed once an ad-fee share of the contract is in a payout
CREATE OR REPLACE FUNCTION "m15_submission_ad_fee_payout_lock"() RETURNS trigger AS $$
BEGIN
  IF NEW."contract_id" IS NULL OR (
    NEW."ad_fee_amount" IS NOT DISTINCT FROM OLD."ad_fee_amount" AND NEW."ad_fee_received_on" IS NOT DISTINCT FROM OLD."ad_fee_received_on"
    AND NEW."ad_fee_received_amount" IS NOT DISTINCT FROM OLD."ad_fee_received_amount") THEN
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
CREATE TRIGGER "contract_submissions_ad_fee_payout_lock" BEFORE UPDATE OF "ad_fee_amount", "ad_fee_received_on", "ad_fee_received_amount" ON "contract_submissions"
  FOR EACH ROW EXECUTE FUNCTION "m15_submission_ad_fee_payout_lock"();

-- ── setting: ad fee split (bp of the ad fee excl. VAT; platform = the rest) — owner decision 2026-12-12 ──
INSERT INTO "settings" ("id", "key", "value", "effective_from", "changed_by", "reason")
VALUES ('set_realestate_adfee_split_v1', 'realestate.adFee.splitBp', '{"STORE": 800, "INTERPRETER": 1200}', '2026-01-01 00:00:00', NULL,
  '사업자 결정 2026-12-12: 부동산 광고료 배분 — QR 매장 8%, 통역원 12%, 플랫폼 나머지(80%)')
ON CONFLICT ("key", "effective_from") DO NOTHING;

-- ── confirmed submissions stay frozen, except the ad fee receipt (recorded / undone by ADMIN after confirmation) ──
CREATE OR REPLACE FUNCTION "m15_freeze_confirmed_submission"() RETURNS trigger AS $$
DECLARE
  allowed text[] := ARRAY['payment_completed_at', 'reviewed_by', 'reviewed_at', 'reject_reason', 'updated_at',
    'ad_fee_received_on', 'ad_fee_received_amount', 'ad_fee_received_method', 'ad_fee_received_ref', 'ad_fee_received_by', 'ad_fee_received_at'];
BEGIN
  IF OLD."status" = 'CONFIRMED' AND (to_jsonb(NEW) - allowed) IS DISTINCT FROM (to_jsonb(OLD) - allowed) THEN
    RAISE EXCEPTION 'IMMUTABLE_CONFIRMED: contract_submissions % is CONFIRMED; only payment_completed_at / ad fee receipt may change', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
