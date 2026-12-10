-- 거래 중단 (partner deactivation): staff accounts suspended because their travel agency / broker office was deactivated
-- carry this mark; re-activating the partner restores only those accounts. Non-destructive (nullable column).
ALTER TABLE "users" ADD COLUMN "partner_suspended_at" TIMESTAMP(3);
