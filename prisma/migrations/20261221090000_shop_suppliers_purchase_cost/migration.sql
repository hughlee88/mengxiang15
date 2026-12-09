-- 2026-12-09 owner decision: two kinds of shop suppliers.
--  · 직접 판매자 (SELLER accounts): unchanged — the platform keeps a fee (product fee split), the seller gets the rest.
--  · 상품 공급자 (shop_suppliers, no login): the platform BUYS platform-listed items and resells them. Items carry
--    매입가 (unit_cost, ADMIN only) + source (SUPPLIER / OWN_STOCK). Orders freeze source / supplier / unit cost at
--    creation (trigger m15_freeze_order_snapshot extended). At fulfilment an order_purchase_costs ORIGINAL row records
--    cost × qty in the settlement month; a return after receipt adds a negative ADJUSTMENT row in the refund month.
--    The monthly commerce closing builds shop_supplier_statements (payable per supplier) next to seller statements.
-- Additive only: new enum / tables / nullable columns. Existing items and orders keep null (legacy = 매입가 미입력).
-- CreateEnum
CREATE TYPE "PurchaseSource" AS ENUM ('SUPPLIER', 'OWN_STOCK');

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "purchase_source" "PurchaseSource",
ADD COLUMN     "shop_supplier_id" TEXT,
ADD COLUMN     "unit_cost" BIGINT;

-- AlterTable
ALTER TABLE "shop_items" ADD COLUMN     "purchase_source" "PurchaseSource",
ADD COLUMN     "shop_supplier_id" TEXT,
ADD COLUMN     "unit_cost" BIGINT;

-- CreateTable
CREATE TABLE "shop_suppliers" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "biz_reg_no" TEXT NOT NULL DEFAULT '',
    "contact_name" TEXT NOT NULL DEFAULT '',
    "phone" TEXT NOT NULL DEFAULT '',
    "email" TEXT NOT NULL DEFAULT '',
    "bank_memo" TEXT NOT NULL DEFAULT '',
    "memo" TEXT NOT NULL DEFAULT '',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" TEXT NOT NULL,
    "updated_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shop_suppliers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_purchase_costs" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "kind" "OrderSplitKind" NOT NULL,
    "refund_id" TEXT,
    "shop_supplier_id" TEXT,
    "qty" INTEGER NOT NULL,
    "unit_cost" BIGINT NOT NULL,
    "amount" BIGINT NOT NULL,
    "month" TEXT NOT NULL,
    "statement_id" TEXT,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_purchase_costs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shop_supplier_statements" (
    "id" TEXT NOT NULL,
    "shop_supplier_id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "seq" INTEGER NOT NULL DEFAULT 1,
    "gross_amount" BIGINT NOT NULL,
    "return_amount" BIGINT NOT NULL,
    "net_amount" BIGINT NOT NULL,
    "carry_in" BIGINT NOT NULL DEFAULT 0,
    "payable_amount" BIGINT NOT NULL,
    "order_count" INTEGER NOT NULL DEFAULT 0,
    "return_count" INTEGER NOT NULL DEFAULT 0,
    "status" "SettlementStatus" NOT NULL,
    "due_date" DATE NOT NULL,
    "paid_at" TIMESTAMP(3),
    "paid_by" TEXT,
    "bank_ref" TEXT,
    "pay_memo" TEXT,
    "commerce_closing_id" TEXT NOT NULL,
    "carried_into_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shop_supplier_statements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "shop_suppliers_active_name_idx" ON "shop_suppliers"("active", "name");

-- CreateIndex
CREATE INDEX "order_purchase_costs_order_id_idx" ON "order_purchase_costs"("order_id");

-- CreateIndex
CREATE INDEX "order_purchase_costs_shop_supplier_id_month_idx" ON "order_purchase_costs"("shop_supplier_id", "month");

-- CreateIndex
CREATE INDEX "order_purchase_costs_month_idx" ON "order_purchase_costs"("month");

-- CreateIndex
CREATE INDEX "order_purchase_costs_statement_id_idx" ON "order_purchase_costs"("statement_id");

-- CreateIndex
CREATE INDEX "shop_supplier_statements_commerce_closing_id_idx" ON "shop_supplier_statements"("commerce_closing_id");

-- CreateIndex
CREATE INDEX "shop_supplier_statements_month_idx" ON "shop_supplier_statements"("month");

-- CreateIndex
CREATE UNIQUE INDEX "shop_supplier_statements_shop_supplier_id_month_seq_key" ON "shop_supplier_statements"("shop_supplier_id", "month", "seq");

-- CreateIndex
CREATE INDEX "shop_items_shop_supplier_id_idx" ON "shop_items"("shop_supplier_id");

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_shop_supplier_id_fkey" FOREIGN KEY ("shop_supplier_id") REFERENCES "shop_suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_purchase_costs" ADD CONSTRAINT "order_purchase_costs_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_purchase_costs" ADD CONSTRAINT "order_purchase_costs_refund_id_fkey" FOREIGN KEY ("refund_id") REFERENCES "order_refunds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_purchase_costs" ADD CONSTRAINT "order_purchase_costs_shop_supplier_id_fkey" FOREIGN KEY ("shop_supplier_id") REFERENCES "shop_suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_purchase_costs" ADD CONSTRAINT "order_purchase_costs_statement_id_fkey" FOREIGN KEY ("statement_id") REFERENCES "shop_supplier_statements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shop_supplier_statements" ADD CONSTRAINT "shop_supplier_statements_shop_supplier_id_fkey" FOREIGN KEY ("shop_supplier_id") REFERENCES "shop_suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shop_supplier_statements" ADD CONSTRAINT "shop_supplier_statements_commerce_closing_id_fkey" FOREIGN KEY ("commerce_closing_id") REFERENCES "commerce_closings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shop_supplier_statements" ADD CONSTRAINT "shop_supplier_statements_carried_into_id_fkey" FOREIGN KEY ("carried_into_id") REFERENCES "shop_supplier_statements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shop_items" ADD CONSTRAINT "shop_items_shop_supplier_id_fkey" FOREIGN KEY ("shop_supplier_id") REFERENCES "shop_suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── consistency checks ──
ALTER TABLE "shop_suppliers" ADD CONSTRAINT "shop_suppliers_name_chk" CHECK (length(btrim("name")) > 0);
ALTER TABLE "shop_items" ADD CONSTRAINT "shop_items_purchase_chk" CHECK (
  (("purchase_source" IS NULL AND "shop_supplier_id" IS NULL) OR ("purchase_source" = 'SUPPLIER' AND "shop_supplier_id" IS NOT NULL)
    OR ("purchase_source" = 'OWN_STOCK' AND "shop_supplier_id" IS NULL))
  AND ("unit_cost" IS NULL OR ("unit_cost" >= 0 AND "purchase_source" IS NOT NULL))
  AND ("seller_type" = 'PLATFORM' OR ("purchase_source" IS NULL AND "unit_cost" IS NULL)));
ALTER TABLE "orders" ADD CONSTRAINT "orders_purchase_chk" CHECK (
  (("purchase_source" IS NULL AND "shop_supplier_id" IS NULL) OR ("purchase_source" = 'SUPPLIER' AND "shop_supplier_id" IS NOT NULL)
    OR ("purchase_source" = 'OWN_STOCK' AND "shop_supplier_id" IS NULL))
  AND ("unit_cost" IS NULL OR ("unit_cost" >= 0 AND "purchase_source" IS NOT NULL))
  AND ("seller_type" = 'PLATFORM' OR ("purchase_source" IS NULL AND "unit_cost" IS NULL)));
ALTER TABLE "order_purchase_costs" ADD CONSTRAINT "order_purchase_costs_values_chk" CHECK (
  "month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' AND "unit_cost" >= 0 AND "amount" = "unit_cost" * "qty"
  AND (("kind" = 'ORIGINAL' AND "qty" > 0 AND "refund_id" IS NULL) OR ("kind" = 'ADJUSTMENT' AND "qty" < 0)));
ALTER TABLE "shop_supplier_statements" ADD CONSTRAINT "shop_supplier_statements_values_chk" CHECK (
  "month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' AND "net_amount" = "gross_amount" - "return_amount" AND "payable_amount" = "net_amount" + "carry_in"
  AND "status" IN ('CONFIRMED', 'PAID', 'CARRIED')
  AND ("status" <> 'PAID' OR ("paid_at" IS NOT NULL AND "bank_ref" IS NOT NULL)));

-- ── orders: the purchase snapshot is frozen at creation like the fee split / priced line ──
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
  IF NEW."purchase_source" IS DISTINCT FROM OLD."purchase_source" OR NEW."shop_supplier_id" IS DISTINCT FROM OLD."shop_supplier_id"
     OR NEW."unit_cost" IS DISTINCT FROM OLD."unit_cost" THEN
    RAISE EXCEPTION 'IMMUTABLE_SNAPSHOT: orders purchase cost / supplier cannot change after creation' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- ── order_purchase_costs: never deleted; only the statement link changes, and not once that statement is PAID ──
CREATE OR REPLACE FUNCTION "m15_order_purchase_cost_lock"() RETURNS trigger AS $$
DECLARE st text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'IMMUTABLE_COST: order_purchase_costs % cannot be deleted', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF (to_jsonb(NEW) - 'statement_id') IS DISTINCT FROM (to_jsonb(OLD) - 'statement_id') THEN
    RAISE EXCEPTION 'IMMUTABLE_COST: order_purchase_costs % cannot change (add an ADJUSTMENT row)', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."statement_id" IS NOT NULL AND NEW."statement_id" IS DISTINCT FROM OLD."statement_id" THEN
    SELECT "status"::text INTO st FROM "shop_supplier_statements" WHERE "id" = OLD."statement_id";
    IF st = 'PAID' THEN
      RAISE EXCEPTION 'PAYOUT_LOCKED: order_purchase_costs % is in PAID statement %', OLD."id", OLD."statement_id" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "order_purchase_costs_lock" BEFORE UPDATE OR DELETE ON "order_purchase_costs" FOR EACH ROW EXECUTE FUNCTION "m15_order_purchase_cost_lock"();

-- ── a PAID supplier statement is final ──
CREATE OR REPLACE FUNCTION "m15_shop_supplier_statement_paid_frozen"() RETURNS trigger AS $$
BEGIN
  IF OLD."status" = 'PAID' THEN
    RAISE EXCEPTION 'PAYOUT_LOCKED: shop_supplier_statements % is PAID', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "shop_supplier_statements_paid_frozen" BEFORE UPDATE OR DELETE ON "shop_supplier_statements" FOR EACH ROW EXECUTE FUNCTION "m15_shop_supplier_statement_paid_frozen"();
