-- 2026-12-09 owner decision (travel products): the registered travel agency receives the inquiry, contacts the
-- customer directly (WeChat / phone), collects the money itself and records the result (여행 예약 실적). The platform
-- supervises and collects its commission, due service date + 1 day (KST).
--  (1) inquiries.agency_id — TOUR inquiries submitted under consent 2026-12-v2 are routed to the product's agency.
--      NOT backfilled: earlier customers consented to the platform only, so their inquiries stay ADMIN-handled.
--  (2) travel_bookings — one per inquiry, fee split snapshot frozen at confirmation (TB-00001 numbers).
--  (3) settings: consent.currentVersion → 2026-12-v2 (TOUR consent now names the agency as recipient; stale forms get
--      409 CONSENT_VERSION_CHANGED), travel.resultMissingDays (결과 미입력 flag for ADMIN, initial 3 days) and
--      travel.booking.policy (full prepayment; refund 100% at D-3 or earlier, 50% at D-2 / D-1, 0% same day / no-show;
--      platform 50% of the forfeited amount).
-- Additive only: new enum / table / nullable column / settings versions; no existing row is changed.
CREATE SEQUENCE IF NOT EXISTS "travel_booking_no_seq" AS integer START WITH 1 MINVALUE 1;

-- CreateEnum
CREATE TYPE "TravelBookingStatus" AS ENUM ('CONFIRMED', 'COMPLETED', 'CANCELLED', 'NO_SHOW');

-- AlterTable
ALTER TABLE "inquiries" ADD COLUMN     "agency_id" TEXT;

-- CreateTable
CREATE TABLE "travel_bookings" (
    "id" TEXT NOT NULL,
    "booking_no" TEXT NOT NULL DEFAULT ('TB-'::text || lpad((nextval('travel_booking_no_seq'::regclass))::text, 5, '0'::text)),
    "inquiry_id" TEXT NOT NULL,
    "travel_product_id" TEXT NOT NULL,
    "agency_id" TEXT NOT NULL,
    "item_title" TEXT NOT NULL DEFAULT '',
    "status" "TravelBookingStatus" NOT NULL DEFAULT 'CONFIRMED',
    "service_date" DATE NOT NULL,
    "people" INTEGER NOT NULL,
    "amount" BIGINT NOT NULL,
    "payment_received_on" DATE NOT NULL,
    "policy_snapshot" JSONB NOT NULL,
    "refund_amount" BIGINT NOT NULL DEFAULT 0,
    "kept_amount" BIGINT NOT NULL,
    "refund_override_reason" TEXT,
    "memo" TEXT NOT NULL DEFAULT '',
    "fee_split_version_id" TEXT NOT NULL,
    "fee_split_snapshot" JSONB NOT NULL,
    "commission_due" BIGINT NOT NULL,
    "commission_lines" JSONB NOT NULL,
    "due_date" DATE NOT NULL,
    "confirmed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmed_by" TEXT NOT NULL,
    "completed_at" TIMESTAMP(3),
    "completed_by" TEXT,
    "cancelled_on" DATE,
    "cancelled_by" TEXT,
    "cancel_reason" TEXT,
    "no_show_at" TIMESTAMP(3),
    "commission_paid_on" DATE,
    "commission_paid_amount" BIGINT,
    "commission_paid_method" TEXT,
    "commission_paid_ref" TEXT,
    "commission_paid_by" TEXT,
    "commission_paid_at" TIMESTAMP(3),
    "overdue_notified_on" DATE,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "travel_bookings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "travel_bookings_booking_no_key" ON "travel_bookings"("booking_no");

-- CreateIndex
CREATE UNIQUE INDEX "travel_bookings_inquiry_id_key" ON "travel_bookings"("inquiry_id");

-- CreateIndex
CREATE INDEX "travel_bookings_agency_id_service_date_idx" ON "travel_bookings"("agency_id", "service_date");

-- CreateIndex
CREATE INDEX "travel_bookings_status_due_date_idx" ON "travel_bookings"("status", "due_date");

-- CreateIndex
CREATE INDEX "travel_bookings_commission_paid_at_due_date_idx" ON "travel_bookings"("commission_paid_at", "due_date");

-- CreateIndex
CREATE INDEX "inquiries_agency_id_kind_idx" ON "inquiries"("agency_id", "kind");

-- AddForeignKey
ALTER TABLE "travel_bookings" ADD CONSTRAINT "travel_bookings_inquiry_id_fkey" FOREIGN KEY ("inquiry_id") REFERENCES "inquiries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "travel_bookings" ADD CONSTRAINT "travel_bookings_travel_product_id_fkey" FOREIGN KEY ("travel_product_id") REFERENCES "travel_products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "travel_bookings" ADD CONSTRAINT "travel_bookings_agency_id_fkey" FOREIGN KEY ("agency_id") REFERENCES "agencies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "travel_bookings" ADD CONSTRAINT "travel_bookings_fee_split_version_id_fkey" FOREIGN KEY ("fee_split_version_id") REFERENCES "product_fee_split_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER SEQUENCE "travel_booking_no_seq" OWNED BY "travel_bookings"."booking_no";

-- money is never negative; the refund never exceeds what was received; a CANCELLED booking has its date and reason
ALTER TABLE "travel_bookings" ADD CONSTRAINT "travel_bookings_money_check"
  CHECK ("amount" >= 0 AND "refund_amount" >= 0 AND "refund_amount" <= "amount" AND "kept_amount" = "amount" - "refund_amount" AND "commission_due" >= 0);
ALTER TABLE "travel_bookings" ADD CONSTRAINT "travel_bookings_people_check" CHECK ("people" >= 1);
ALTER TABLE "travel_bookings" ADD CONSTRAINT "travel_bookings_cancel_check"
  CHECK ("status" <> 'CANCELLED' OR ("cancelled_on" IS NOT NULL AND "cancel_reason" IS NOT NULL));

INSERT INTO "settings" ("id", "key", "value", "effective_from", "changed_by", "reason") VALUES
  ('set_consent_version_v2',    'consent.currentVersion',   '"2026-12-v2"', '2026-12-09T00:00:00Z', NULL, '여행 상품 문의: 고객 연락처를 담당 여행사에 제공 (사업자 결정 2026-12-09)'),
  ('set_travel_result_missing', 'travel.resultMissingDays', '3',            '2026-01-01T00:00:00Z', NULL, '여행 상품 문의 결과 미입력 표시: 접수일·여행일 중 늦은 날 + N일 (사업자 결정 2026-12-09)'),
  ('set_travel_booking_policy', 'travel.booking.policy',
   '{"tiers":[{"minDaysBefore":3,"refundBp":10000},{"minDaysBefore":1,"refundBp":5000},{"minDaysBefore":0,"refundBp":0}],"forfeitPlatformBp":5000}',
   '2026-01-01T00:00:00Z', NULL, '여행사 직접 수납: 3일 전 이상 100% / 1~2일 전 50% / 당일·노쇼 0% 환불, 위약금은 플랫폼 50%·여행사 50% (사업자 결정 2026-12-09)')
ON CONFLICT ("key", "effective_from") DO NOTHING;
