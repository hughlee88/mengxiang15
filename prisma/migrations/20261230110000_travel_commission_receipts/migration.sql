-- Owner decision 2026-12-13: the travel agency may pay the platform commission (commission_due, VAT included) in several
-- parts, the same way as the real-estate ad fee (20261227090000_ad_fee_partial_receipts). One receipt record per payment
-- in travel_commission_receipts; 미납 / 일부 입금 / 완납 are derived on the booking by triggers.
-- Non-destructive: the single-payment columns travel_bookings.commission_paid_* stay (LEGACY, no longer written); each
-- booking already marked paid gets one receipt carrying that record over.

-- ── receipts ──
CREATE TABLE "travel_commission_receipts" (
  "id" TEXT NOT NULL,
  "booking_id" TEXT NOT NULL,
  "received_on" DATE NOT NULL,
  "amount" BIGINT NOT NULL,
  "method" TEXT NOT NULL,
  "memo" TEXT NOT NULL DEFAULT '',
  "recorded_by" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "travel_commission_receipts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "travel_commission_receipts_chk" CHECK ("amount" > 0 AND "method" IN ('TRANSFER', 'CASH', 'OTHER'))
);
CREATE INDEX "travel_commission_receipts_booking_id_received_on_idx" ON "travel_commission_receipts"("booking_id", "received_on");
CREATE INDEX "travel_commission_receipts_received_on_idx" ON "travel_commission_receipts"("received_on");
ALTER TABLE "travel_commission_receipts" ADD CONSTRAINT "travel_commission_receipts_booking_id_fkey" FOREIGN KEY ("booking_id") REFERENCES "travel_bookings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── derived payment state on the booking ──
ALTER TABLE "travel_bookings"
  ADD COLUMN "commission_paid_total" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "commission_paid_in_full_on" DATE;
ALTER TABLE "travel_bookings" ADD CONSTRAINT "travel_bookings_commission_paid_chk" CHECK (
  "commission_paid_total" >= 0 AND ("commission_paid_in_full_on" IS NULL OR "commission_paid_total" > 0));
CREATE INDEX "travel_bookings_commission_paid_in_full_on_due_date_idx" ON "travel_bookings"("commission_paid_in_full_on", "due_date");

-- ── carry the legacy single payment records over (before the triggers below exist; both statements are idempotent and
-- also valid once the triggers exist — tests/unit/travel-commission-receipts-db.test.ts replays them) ──
-- amount = the recorded amount, capped at the current commission (an ADMIN correction after payment could have lowered
-- it; the legacy columns keep the original record and the memo says so). Nothing to carry when nothing is due any more.
INSERT INTO "travel_commission_receipts" ("id", "booking_id", "received_on", "amount", "method", "memo", "recorded_by", "created_at")
SELECT 'tcr_legacy_' || b."id",
       b."id",
       COALESCE(b."commission_paid_on", (b."commission_paid_at" + interval '9 hours')::date),
       LEAST(COALESCE(b."commission_paid_amount", b."commission_due"), b."commission_due"),
       CASE WHEN b."commission_paid_method" IN ('TRANSFER', 'CASH', 'OTHER') THEN b."commission_paid_method" ELSE 'OTHER' END,
       concat_ws(' · ', '이전 방식(전액 1회) 수령 기록 이관', NULLIF(b."commission_paid_ref", ''),
         CASE WHEN COALESCE(b."commission_paid_amount", b."commission_due") > b."commission_due"
              THEN '기록 금액 ' || b."commission_paid_amount" || '원 중 현재 수수료 ' || b."commission_due" || '원까지만 이관' END),
       COALESCE(b."commission_paid_by", 'migration'),
       COALESCE(b."commission_paid_at", CURRENT_TIMESTAMP)
  FROM "travel_bookings" b
 WHERE b."commission_paid_at" IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM "travel_commission_receipts" r WHERE r."booking_id" = b."id")
   AND LEAST(COALESCE(b."commission_paid_amount", b."commission_due"), b."commission_due") > 0
 ORDER BY b."id";

UPDATE "travel_bookings" b
   SET "commission_paid_total" = r."paid",
       "commission_paid_in_full_on" = CASE WHEN r."paid" = b."commission_due" THEN r."last_on" ELSE NULL END
  FROM (SELECT "booking_id", SUM("amount") AS "paid", MAX("received_on") AS "last_on" FROM "travel_commission_receipts" GROUP BY "booking_id") r
 WHERE r."booking_id" = b."id";

-- ── booking: the derived columns follow the receipts and the commission due ──
-- commission_paid_total is written only by the receipt trigger (depth ≥ 2); a commission change below what was already
-- paid is refused; commission_paid_in_full_on = latest receipt date while Σ = commission_due > 0, else NULL.
CREATE OR REPLACE FUNCTION "m15_travel_booking_commission_paid"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW."commission_paid_total" := 0;
    NEW."commission_paid_in_full_on" := NULL;
    RETURN NEW;
  END IF;
  IF NEW."commission_paid_total" IS DISTINCT FROM OLD."commission_paid_total" AND pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'TRAVEL_COMMISSION_DERIVED: travel_bookings.commission_paid_total is derived from travel_commission_receipts'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."commission_paid_total" > NEW."commission_due" THEN
    RAISE EXCEPTION 'COMMISSION_BELOW_PAID: travel_bookings % commission % is below the % already received', NEW."id", NEW."commission_due", NEW."commission_paid_total"
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."commission_paid_total" > 0 AND NEW."commission_paid_total" = NEW."commission_due" THEN
    NEW."commission_paid_in_full_on" := (SELECT MAX(r."received_on") FROM "travel_commission_receipts" r WHERE r."booking_id" = NEW."id");
  ELSE
    NEW."commission_paid_in_full_on" := NULL;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "travel_bookings_commission_paid" BEFORE INSERT OR UPDATE ON "travel_bookings"
  FOR EACH ROW EXECUTE FUNCTION "m15_travel_booking_commission_paid"();

-- receipts: only on final bookings (이용 완료 / 노쇼 / 취소) with a commission, Σ ≤ commission_due; never updated
CREATE OR REPLACE FUNCTION "m15_travel_commission_receipt_guard"() RETURNS trigger AS $$
DECLARE
  b "travel_bookings"%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'IMMUTABLE_TRAVEL_COMMISSION_RECEIPT: travel_commission_receipts % cannot be changed (delete it and record a new one)', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO b FROM "travel_bookings" WHERE "id" = (CASE WHEN TG_OP = 'DELETE' THEN OLD."booking_id" ELSE NEW."booking_id" END) FOR UPDATE;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF b."status" NOT IN ('COMPLETED', 'NO_SHOW', 'CANCELLED') OR b."commission_due" <= 0 THEN
    RAISE EXCEPTION 'TRAVEL_COMMISSION_NOT_RECEIVABLE: travel_bookings % has no final commission', NEW."booking_id" USING ERRCODE = 'check_violation';
  END IF;
  IF (SELECT COALESCE(SUM("amount"), 0) FROM "travel_commission_receipts" WHERE "booking_id" = b."id") + NEW."amount" > b."commission_due" THEN
    RAISE EXCEPTION 'TRAVEL_COMMISSION_OVERPAID: receipts of travel_bookings % would exceed the commission due', b."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "travel_commission_receipts_guard" BEFORE INSERT OR UPDATE OR DELETE ON "travel_commission_receipts"
  FOR EACH ROW EXECUTE FUNCTION "m15_travel_commission_receipt_guard"();

CREATE OR REPLACE FUNCTION "m15_travel_commission_receipt_recompute"() RETURNS trigger AS $$
DECLARE
  bid text := CASE WHEN TG_OP = 'DELETE' THEN OLD."booking_id" ELSE NEW."booking_id" END;
BEGIN
  UPDATE "travel_bookings"
     SET "commission_paid_total" = (SELECT COALESCE(SUM(r."amount"), 0) FROM "travel_commission_receipts" r WHERE r."booking_id" = bid)
   WHERE "id" = bid;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "travel_commission_receipts_recompute" AFTER INSERT OR DELETE ON "travel_commission_receipts"
  FOR EACH ROW EXECUTE FUNCTION "m15_travel_commission_receipt_recompute"();
