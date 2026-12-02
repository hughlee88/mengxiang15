-- Commerce settlement month = fulfilment month (owner decision 2026-12-05).
--  The supplier / agency settlement month is the KST month in which the order is FULFILLED (shop: received by the
--  customer / travel: service done), not the payment month. Paid-but-unfulfilled orders are in no statement; the
--  platform keeps the customer's money until fulfilment. Refund before fulfilment: full → no month on any row (never in
--  a statement); partial / none (order ends) → the cancellation month. Refund after fulfilment: KST month of the refund
--  (closed → next open month). order_splits.month stays write-once (m15_order_split_lock).
--  No setting is added: the basis is a fixed owner decision (not a number / party), see src/server/commerce/settlement.ts.
--
--  1. DATA: re-base rows that were given the payment month, only for orders whose rows are all outside any statement /
--     payout and outside any closed month. Settled or closed-month rows are never touched (orders already settled on
--     the payment month stay as they are).
--  2. DB guard: order_splits.month can only be set once the order is fulfilled or cancelled (SETTLE_BEFORE_FULFIL).

-- first month ≥ KST month of ts without a commerce closing (same rule as openCommerceMonth; KST = UTC+9, no DST)
CREATE FUNCTION "m15_tmp_open_commerce_month"(ts timestamp) RETURNS text AS $$
DECLARE m date := date_trunc('month', ts + interval '9 hours')::date;
BEGIN
  WHILE EXISTS (SELECT 1 FROM "commerce_closings" c WHERE c."month" = to_char(m, 'YYYY-MM')) LOOP
    m := (m + interval '1 month')::date;
  END LOOP;
  RETURN to_char(m, 'YYYY-MM');
END $$ LANGUAGE plpgsql;

CREATE TEMP TABLE "m15_tmp_rebase" AS
SELECT o."id",
  CASE
    WHEN o."fulfilled_at" IS NOT NULL THEN "m15_tmp_open_commerce_month"(o."fulfilled_at")
    WHEN o."status" IN ('CANCELLED', 'REFUNDED', 'PARTIALLY_REFUNDED') AND o."paid_at" IS NOT NULL AND o."paid_amount" - o."refund_amount" > 0
      THEN "m15_tmp_open_commerce_month"(COALESCE(o."refunded_at", (SELECT max(r."requested_at") FROM "order_refunds" r WHERE r."order_id" = o."id"), o."cancelled_at"))
    ELSE NULL
  END AS "month",
  o."fulfilled_at" IS NOT NULL AS "fulfilled"
FROM "orders" o
WHERE o."paid_at" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "order_splits" s WHERE s."order_id" = o."id" AND (s."settlement_id" IS NOT NULL OR s."payout_id" IS NOT NULL))
  -- rows in a closed month stay there (e.g. platform-retained rows without a payout): closed months never change
  AND NOT EXISTS (SELECT 1 FROM "order_splits" s JOIN "commerce_closings" c ON c."month" = s."month" WHERE s."order_id" = o."id")
  AND o."settlement_id" IS NULL;

-- one-time conversion: the write-once month trigger is bypassed for these unsettled rows only
ALTER TABLE "order_splits" DISABLE TRIGGER "order_splits_lock";
-- ORIGINAL rows: fulfilment month / cancellation month / none
UPDATE "order_splits" s SET "month" = r."month"
FROM "m15_tmp_rebase" r WHERE s."order_id" = r."id" AND s."kind" = 'ORIGINAL' AND s."month" IS DISTINCT FROM r."month";
-- ADJUSTMENT rows before fulfilment follow the order (net only); after fulfilment they keep their refund month
UPDATE "order_splits" s SET "month" = r."month"
FROM "m15_tmp_rebase" r WHERE s."order_id" = r."id" AND s."kind" = 'ADJUSTMENT' AND NOT r."fulfilled" AND s."month" IS DISTINCT FROM r."month";
ALTER TABLE "order_splits" ENABLE TRIGGER "order_splits_lock";
UPDATE "orders" o SET "settle_month" = r."month" FROM "m15_tmp_rebase" r WHERE o."id" = r."id" AND o."settle_month" IS DISTINCT FROM r."month";

DROP TABLE "m15_tmp_rebase";
DROP FUNCTION "m15_tmp_open_commerce_month"(timestamp);

-- ── guard: no settlement month before the order is fulfilled (or ended by a cancellation) ──
CREATE OR REPLACE FUNCTION "m15_order_split_settle_after_fulfil"() RETURNS trigger AS $$
BEGIN
  IF NEW."month" IS NOT NULL AND (TG_OP = 'INSERT' OR OLD."month" IS NULL) THEN
    IF NOT EXISTS (SELECT 1 FROM "orders" o WHERE o."id" = NEW."order_id" AND (o."fulfilled_at" IS NOT NULL OR o."cancelled_at" IS NOT NULL)) THEN
      RAISE EXCEPTION 'SETTLE_BEFORE_FULFIL: order_splits % — order % is not fulfilled yet', NEW."id", NEW."order_id" USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "order_splits_settle_after_fulfil" BEFORE INSERT OR UPDATE OF "month" ON "order_splits" FOR EACH ROW EXECUTE FUNCTION "m15_order_split_settle_after_fulfil"();
