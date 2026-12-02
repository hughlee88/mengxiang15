-- W4 commerce (HANDOFF 3.6 B, 4장 3·5·6; owner decisions 2026-12-05 on refunds / cancellations):
--  * orders: order number (O-00001), status lifecycle PENDING_PAYMENT → PAID → FULFILLED → CLOSED / CANCELLED / REFUNDED /
--    PARTIALLY_REFUNDED, manual payment confirmation (phase 1, no PG), travel service date, refund policy snapshot
--  * order_refunds (append-only), order_splits ORIGINAL + ADJUSTMENT deltas with settlement month / statement / payout
--  * commerce_closings + seller_settlements (seq, carry-over) + payouts.commerce_closing_id
--  * partner_ad_invoices (monthly fixed ad fees)
--  * party_types.vat_on_fee (VAT charged on top of the party's commerce fee; initial: PLATFORM-resolver type)
--  * settings: refund.travel.tiers, refund.shop, commerce.rounding
-- Orders existed only as dev / test rows before (no code created them) — payment_status is mapped to status.

CREATE SEQUENCE IF NOT EXISTS "order_no_seq" AS integer START WITH 1 MINVALUE 1;

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('PENDING_PAYMENT', 'PAID', 'FULFILLED', 'CLOSED', 'CANCELLED', 'REFUNDED', 'PARTIALLY_REFUNDED');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'TRANSFER', 'WECHAT', 'ALIPAY', 'OTHER');

-- CreateEnum
CREATE TYPE "OrderSplitKind" AS ENUM ('ORIGINAL', 'ADJUSTMENT');

-- CreateEnum
CREATE TYPE "PartnerInvoiceStatus" AS ENUM ('ISSUED', 'PAID', 'VOID');

-- AlterEnum
ALTER TYPE "SettlementStatus" ADD VALUE 'CARRIED';

-- DropForeignKey
ALTER TABLE "order_splits" DROP CONSTRAINT "order_splits_order_id_fkey";

-- DropIndex
DROP INDEX "orders_store_id_created_at_idx";

-- DropIndex
DROP INDEX "seller_settlements_seller_type_seller_id_month_key";

-- AlterTable
ALTER TABLE "order_splits" ADD COLUMN     "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "kind" "OrderSplitKind" NOT NULL DEFAULT 'ORIGINAL',
ADD COLUMN     "month" TEXT,
ADD COLUMN     "payout_id" TEXT,
ADD COLUMN     "refund_id" TEXT,
ADD COLUMN     "settlement_id" TEXT,
ADD COLUMN     "sort" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "cancel_reason" TEXT,
ADD COLUMN     "cancelled_by" TEXT,
ADD COLUMN     "closed_at" TIMESTAMP(3),
ADD COLUMN     "closed_by" TEXT,
ADD COLUMN     "created_by" TEXT,
ADD COLUMN     "fulfilled_at" TIMESTAMP(3),
ADD COLUMN     "fulfilled_by" TEXT,
ADD COLUMN     "inquiry_id" TEXT,
ADD COLUMN     "item_title" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "memo" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "order_no" TEXT NOT NULL DEFAULT ('O-'::text || lpad((nextval('order_no_seq'::regclass))::text, 5, '0'::text)),
ADD COLUMN     "paid_amount" BIGINT,
ADD COLUMN     "paid_at" TIMESTAMP(3),
ADD COLUMN     "payment_method" "PaymentMethod",
ADD COLUMN     "payment_ref" TEXT,
ADD COLUMN     "price_note" TEXT,
ADD COLUMN     "refund_policy_snapshot" JSONB,
ADD COLUMN     "service_date" DATE,
ADD COLUMN     "status" "OrderStatus" NOT NULL DEFAULT 'PENDING_PAYMENT',
ADD COLUMN     "stock_deducted" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "party_types" ADD COLUMN     "vat_on_fee" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "payouts" ADD COLUMN     "commerce_closing_id" TEXT;

-- AlterTable
ALTER TABLE "seller_settlements" ADD COLUMN     "carried_into_id" TEXT,
ADD COLUMN     "carry_in" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "commerce_closing_id" TEXT,
ADD COLUMN     "order_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "payable_amount" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "seq" INTEGER NOT NULL DEFAULT 1;

-- backfill status from the W1 payment_status column (no code wrote orders before W4; dev / test rows only)
UPDATE "orders" SET "status" = (CASE "payment_status"::text
    WHEN 'PENDING' THEN 'PENDING_PAYMENT' WHEN 'CONFIRMED' THEN 'PAID' ELSE "payment_status"::text END)::"OrderStatus",
  "paid_at" = CASE WHEN "payment_status"::text <> 'PENDING' THEN COALESCE("confirmed_at", "created_at") END,
  "paid_amount" = CASE WHEN "payment_status"::text <> 'PENDING' THEN "amount" END;
UPDATE "orders" SET "category" = 'TRAVEL' WHERE "kind" = 'TRAVEL' AND "category" <> 'TRAVEL';
UPDATE "orders" SET "kind" = 'TRAVEL' WHERE "category" = 'TRAVEL' AND "kind" <> 'TRAVEL';
ALTER TABLE "orders" DROP COLUMN "payment_status";

-- DropEnum
DROP TYPE "PaymentStatus";

-- CreateTable
CREATE TABLE "order_refunds" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "computed_amount" BIGINT NOT NULL,
    "retained_after" BIGINT NOT NULL,
    "method" "PaymentMethod",
    "refunded_at" TIMESTAMP(3) NOT NULL,
    "reference" TEXT,
    "reason" TEXT NOT NULL,
    "requested_at" TIMESTAMP(3) NOT NULL,
    "unopened" BOOLEAN,
    "rule_code" TEXT NOT NULL,
    "rule_detail" JSONB NOT NULL,
    "override_reason" TEXT,
    "restocked_qty" INTEGER NOT NULL DEFAULT 0,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_refunds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "commerce_closings" (
    "id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "closed_at" TIMESTAMP(3) NOT NULL,
    "closed_by" TEXT NOT NULL,
    "reopen_count" INTEGER NOT NULL DEFAULT 0,
    "last_reopen_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commerce_closings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "partner_ad_invoices" (
    "id" TEXT NOT NULL,
    "partner_id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "vat_bp" INTEGER NOT NULL,
    "vat_amount" BIGINT NOT NULL,
    "total" BIGINT NOT NULL,
    "status" "PartnerInvoiceStatus" NOT NULL DEFAULT 'ISSUED',
    "fee_split_version_id" TEXT,
    "split_snapshot" JSONB,
    "payment_method" "PaymentMethod",
    "paid_at" TIMESTAMP(3),
    "payment_ref" TEXT,
    "confirmed_by" TEXT,
    "memo" TEXT NOT NULL DEFAULT '',
    "void_reason" TEXT,
    "voided_by" TEXT,
    "voided_at" TIMESTAMP(3),
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "partner_ad_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "order_refunds_order_id_created_at_idx" ON "order_refunds"("order_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "commerce_closings_month_key" ON "commerce_closings"("month");

-- CreateIndex
CREATE INDEX "partner_ad_invoices_partner_id_month_idx" ON "partner_ad_invoices"("partner_id", "month");

-- CreateIndex
CREATE INDEX "partner_ad_invoices_month_status_idx" ON "partner_ad_invoices"("month", "status");

-- CreateIndex
CREATE INDEX "favorites_user_id_created_at_idx" ON "favorites"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "order_splits_month_payout_id_idx" ON "order_splits"("month", "payout_id");

-- CreateIndex
CREATE INDEX "order_splits_settlement_id_idx" ON "order_splits"("settlement_id");

-- CreateIndex
CREATE INDEX "order_splits_payout_id_idx" ON "order_splits"("payout_id");

-- CreateIndex
CREATE UNIQUE INDEX "orders_order_no_key" ON "orders"("order_no");

-- CreateIndex
CREATE INDEX "orders_store_id_paid_at_idx" ON "orders"("store_id", "paid_at");

-- CreateIndex
CREATE INDEX "orders_status_created_at_idx" ON "orders"("status", "created_at");

-- CreateIndex
CREATE INDEX "orders_user_id_created_at_idx" ON "orders"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "orders_inquiry_id_idx" ON "orders"("inquiry_id");

-- CreateIndex
CREATE INDEX "payouts_commerce_closing_id_idx" ON "payouts"("commerce_closing_id");

-- CreateIndex
CREATE INDEX "seller_settlements_commerce_closing_id_idx" ON "seller_settlements"("commerce_closing_id");

-- CreateIndex
CREATE UNIQUE INDEX "seller_settlements_seller_type_seller_id_month_seq_key" ON "seller_settlements"("seller_type", "seller_id", "month", "seq");

-- AddForeignKey
ALTER TABLE "order_refunds" ADD CONSTRAINT "order_refunds_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_splits" ADD CONSTRAINT "order_splits_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_splits" ADD CONSTRAINT "order_splits_refund_id_fkey" FOREIGN KEY ("refund_id") REFERENCES "order_refunds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_splits" ADD CONSTRAINT "order_splits_settlement_id_fkey" FOREIGN KEY ("settlement_id") REFERENCES "seller_settlements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_splits" ADD CONSTRAINT "order_splits_payout_id_fkey" FOREIGN KEY ("payout_id") REFERENCES "payouts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seller_settlements" ADD CONSTRAINT "seller_settlements_commerce_closing_id_fkey" FOREIGN KEY ("commerce_closing_id") REFERENCES "commerce_closings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seller_settlements" ADD CONSTRAINT "seller_settlements_carried_into_id_fkey" FOREIGN KEY ("carried_into_id") REFERENCES "seller_settlements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "partner_ad_invoices" ADD CONSTRAINT "partner_ad_invoices_partner_id_fkey" FOREIGN KEY ("partner_id") REFERENCES "partners"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_commerce_closing_id_fkey" FOREIGN KEY ("commerce_closing_id") REFERENCES "commerce_closings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── integrity ──
ALTER TABLE "orders" ADD CONSTRAINT "orders_w4_chk" CHECK (
  "qty" >= 1 AND "unit_price" >= 0 AND "amount" = "unit_price" * "qty"
  AND ("paid_amount" IS NULL OR "paid_amount" >= 0)
  AND "refund_amount" >= 0 AND "refund_amount" <= COALESCE("paid_amount", 0)
  AND "stock_deducted" >= 0
  AND (("kind" = 'TRAVEL') = ("category" = 'TRAVEL'))
  AND ("settle_month" IS NULL OR "settle_month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
  AND ("status" = 'PENDING_PAYMENT' OR "status" = 'CANCELLED' OR ("paid_at" IS NOT NULL AND "paid_amount" IS NOT NULL))
  AND ("status" <> 'PENDING_PAYMENT' OR ("paid_at" IS NULL AND "paid_amount" IS NULL))
  AND ("order_no" ~ '^O-[0-9]{5,}$'));
ALTER TABLE "order_splits" ADD CONSTRAINT "order_splits_w4_chk" CHECK (
  ("kind" <> 'ORIGINAL' OR ("amount" >= 0 AND "vat_amount" >= 0 AND "base" >= 0 AND "refund_id" IS NULL))
  AND ("kind" <> 'ADJUSTMENT' OR "refund_id" IS NOT NULL)
  AND ("month" IS NULL OR "month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
  AND (NOT "is_supplier_remainder" OR ("vat_amount" = 0 AND "mode" IS NULL)));
ALTER TABLE "order_refunds" ADD CONSTRAINT "order_refunds_values_chk" CHECK (
  "amount" >= 0 AND "computed_amount" >= 0 AND "retained_after" >= 0 AND length(btrim("reason")) > 0
  AND ("rule_code" <> 'ADMIN_OVERRIDE' OR ("override_reason" IS NOT NULL AND length(btrim("override_reason")) > 0))
  AND ("amount" = 0 OR "method" IS NOT NULL) AND "restocked_qty" >= 0);
ALTER TABLE "seller_settlements" ADD CONSTRAINT "seller_settlements_w4_chk" CHECK (
  "seq" >= 1 AND "month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' AND "payable_amount" = "net_amount" + "carry_in"
  AND "net_amount" = "gross_amount" - "refund_amount" - "deduction_total"
  AND ("status"::text <> 'CARRIED' OR ("payout_id" IS NULL AND "payable_amount" <= 0))
  AND ("status"::text NOT IN ('CONFIRMED', 'PAID') OR "payout_id" IS NOT NULL));
ALTER TABLE "commerce_closings" ADD CONSTRAINT "commerce_closings_month_chk" CHECK ("month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_one_closing_chk" CHECK ("closing_id" IS NULL OR "commerce_closing_id" IS NULL);
ALTER TABLE "partner_ad_invoices" ADD CONSTRAINT "partner_ad_invoices_values_chk" CHECK (
  "month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' AND "amount" >= 0 AND "vat_amount" >= 0 AND "vat_bp" BETWEEN 0 AND 10000
  AND "total" = "amount" + "vat_amount"
  AND ("status" <> 'PAID' OR ("paid_at" IS NOT NULL AND "payment_method" IS NOT NULL))
  AND ("status" <> 'VOID' OR ("void_reason" IS NOT NULL AND length(btrim("void_reason")) > 0)));
ALTER TABLE "favorites" ADD CONSTRAINT "favorites_target_type_chk" CHECK ("target_type" IN ('listing', 'shop_item', 'tour', 'travel_product', 'partner'));

-- ── orders: snapshots and the priced line are fixed at creation ──
CREATE OR REPLACE FUNCTION "m15_freeze_order_snapshot"() RETURNS trigger AS $$
BEGIN
  IF NEW."fee_split_version_id" IS DISTINCT FROM OLD."fee_split_version_id" OR NEW."fee_split_snapshot" IS DISTINCT FROM OLD."fee_split_snapshot" THEN
    RAISE EXCEPTION 'IMMUTABLE_SNAPSHOT: orders.fee_split_snapshot cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."refund_policy_snapshot" IS DISTINCT FROM OLD."refund_policy_snapshot" OR NEW."order_no" IS DISTINCT FROM OLD."order_no"
     OR NEW."kind" IS DISTINCT FROM OLD."kind" OR NEW."item_id" IS DISTINCT FROM OLD."item_id" OR NEW."qty" IS DISTINCT FROM OLD."qty"
     OR NEW."unit_price" IS DISTINCT FROM OLD."unit_price" OR NEW."amount" IS DISTINCT FROM OLD."amount"
     OR NEW."seller_type" IS DISTINCT FROM OLD."seller_type" OR NEW."seller_id" IS DISTINCT FROM OLD."seller_id" THEN
    RAISE EXCEPTION 'IMMUTABLE_SNAPSHOT: orders line / refund policy cannot change after creation' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- ── order_refunds: append-only ──
CREATE OR REPLACE FUNCTION "m15_append_only"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'APPEND_ONLY: % rows cannot be %', TG_TABLE_NAME, lower(TG_OP) USING ERRCODE = 'check_violation';
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "order_refunds_append_only" BEFORE UPDATE OR DELETE ON "order_refunds" FOR EACH ROW EXECUTE FUNCTION "m15_append_only"();

-- ── order_splits: amounts never change; month is set once; payout link only detaches while the payout is PENDING ──
CREATE OR REPLACE FUNCTION "m15_order_split_lock"() RETURNS trigger AS $$
DECLARE st text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'IMMUTABLE_SPLIT: order_splits % cannot be deleted', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF (to_jsonb(NEW) - 'month' - 'payout_id' - 'settlement_id') IS DISTINCT FROM (to_jsonb(OLD) - 'month' - 'payout_id' - 'settlement_id') THEN
    RAISE EXCEPTION 'IMMUTABLE_SPLIT: order_splits % amounts cannot change (add an ADJUSTMENT row)', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."month" IS NOT NULL AND NEW."month" IS DISTINCT FROM OLD."month" THEN
    RAISE EXCEPTION 'IMMUTABLE_SPLIT: order_splits % month is already set', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."payout_id" IS NOT NULL AND (NEW."payout_id" IS DISTINCT FROM OLD."payout_id" OR NEW."settlement_id" IS DISTINCT FROM OLD."settlement_id") THEN
    SELECT "status"::text INTO st FROM "payouts" WHERE "id" = OLD."payout_id";
    IF st = 'PAID' OR NEW."payout_id" IS NOT NULL THEN
      RAISE EXCEPTION 'PAYOUT_LOCKED: order_splits % is in payout % (%)', OLD."id", OLD."payout_id", st USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "order_splits_lock" BEFORE UPDATE OR DELETE ON "order_splits" FOR EACH ROW EXECUTE FUNCTION "m15_order_split_lock"();

-- ── a PAID supplier statement is final ──
CREATE OR REPLACE FUNCTION "m15_seller_settlement_paid_frozen"() RETURNS trigger AS $$
BEGIN
  IF OLD."status" = 'PAID' THEN
    RAISE EXCEPTION 'PAYOUT_LOCKED: seller_settlements % is PAID', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "seller_settlements_paid_frozen" BEFORE UPDATE OR DELETE ON "seller_settlements" FOR EACH ROW EXECUTE FUNCTION "m15_seller_settlement_paid_frozen"();

-- ── partner ad invoices: one non-VOID invoice per partner and month; PAID / VOID are final ──
CREATE OR REPLACE FUNCTION "m15_partner_invoice_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'APPEND_ONLY: partner_ad_invoices cannot be deleted (void it)' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD."status" IN ('PAID', 'VOID') THEN
      RAISE EXCEPTION 'IMMUTABLE_INVOICE: partner_ad_invoices % is %', OLD."id", OLD."status" USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."amount" IS DISTINCT FROM OLD."amount" OR NEW."vat_amount" IS DISTINCT FROM OLD."vat_amount" OR NEW."partner_id" IS DISTINCT FROM OLD."partner_id"
       OR NEW."month" IS DISTINCT FROM OLD."month" OR NEW."split_snapshot" IS DISTINCT FROM OLD."split_snapshot" THEN
      RAISE EXCEPTION 'IMMUTABLE_INVOICE: void the invoice and issue a new one' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW."status" <> 'VOID' AND EXISTS (SELECT 1 FROM "partner_ad_invoices" i WHERE i."partner_id" = NEW."partner_id" AND i."month" = NEW."month" AND i."status" <> 'VOID' AND i."id" <> NEW."id") THEN
    RAISE EXCEPTION 'INVOICE_EXISTS: partner % already has an invoice for %', NEW."partner_id", NEW."month" USING ERRCODE = 'unique_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "partner_ad_invoices_guard" BEFORE INSERT OR UPDATE OR DELETE ON "partner_ad_invoices" FOR EACH ROW EXECUTE FUNCTION "m15_partner_invoice_guard"();

-- ── DATA ──
-- VAT on the platform's commerce fee ("플랫폼 수수료 10%, 부가세 별도"). Operator can change per party type.
UPDATE "party_types" SET "vat_on_fee" = true WHERE "resolver" = 'PLATFORM';

-- Refund / cancellation rules (owner decision 2026-12-05; legal review pending — change via /api/admin/settings).
-- Orders copy the rule in force at creation (orders.refund_policy_snapshot).
INSERT INTO "settings" ("id", "key", "value", "effective_from", "changed_by", "reason") VALUES
  ('set_refund_travel_tiers_1', 'refund.travel.tiers',
   '[{"minDaysBefore":2,"refundBp":10000},{"minDaysBefore":1,"refundBp":5000},{"minDaysBefore":0,"refundBp":0}]',
   '2026-01-01T00:00:00Z', NULL, '사업자 결정 2026-12-05: 여행 당일 취소 0%, 1일 전 50%, 2일 전까지 100% 환불 (한국 시간 달력일 기준, 법률 검토 대기)'),
  ('set_refund_shop_1', 'refund.shop',
   '{"fullRefundSameDayUnopened":true,"otherwise":"none","beforeReceipt":"full"}',
   '2026-01-01T00:00:00Z', NULL, '사업자 결정 2026-12-05: 수령 당일·미개봉만 전액 환불, 그 외 취소 불가 (수령 전 취소는 전액 환불 — 확인 필요, 법률 검토 대기)'),
  ('set_commerce_rounding_1', 'commerce.rounding', '{"mode":"FLOOR","unit":1}',
   '2026-01-01T00:00:00Z', NULL, '쇼핑·여행 수수료·부가세 끝수 처리: 원 단위 절사 (HANDOFF 3.6 C)')
ON CONFLICT ("key", "effective_from") DO NOTHING;
