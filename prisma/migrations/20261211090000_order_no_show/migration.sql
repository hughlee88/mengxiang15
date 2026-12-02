-- Travel no-show (owner decision): POST /api/admin/orders/:id/no-show — PAID travel order whose service date (KST) has
-- passed → FULFILLED with fulfilment_type NO_SHOW (no refund; the payment is the agency's sale). Settlement month = KST
-- month of the service date (next open month when that month is already closed), not the month it was processed.

-- CreateEnum
CREATE TYPE "FulfilmentType" AS ENUM ('NORMAL', 'NO_SHOW');

-- AlterTable
ALTER TABLE "orders" ADD COLUMN "fulfilment_note" TEXT,
ADD COLUMN "fulfilment_type" "FulfilmentType";

-- DATA: orders already fulfilled were fulfilled normally
UPDATE "orders" SET "fulfilment_type" = 'NORMAL' WHERE "fulfilled_at" IS NOT NULL;

-- guard: fulfilment type is set exactly when the order is fulfilled
ALTER TABLE "orders" ADD CONSTRAINT "orders_fulfilment_type_check" CHECK (("fulfilled_at" IS NULL) = ("fulfilment_type" IS NULL));
