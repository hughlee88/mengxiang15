-- Owner decision 2026-12-12: direct sellers (SELLER accounts) get a settlement bank account, entered by ADMIN in
-- 상품공급자·판매자 → 직접 판매자 (like the QR store / agency accounts). One row per seller user. Additive only.
CREATE TABLE "seller_payout_accounts" (
  "user_id" TEXT NOT NULL,
  "bank_name" TEXT NOT NULL DEFAULT '',
  "bank_account" TEXT NOT NULL DEFAULT '',
  "account_holder" TEXT NOT NULL DEFAULT '',
  "biz_reg_no" TEXT NOT NULL DEFAULT '',
  "updated_by" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "seller_payout_accounts_pkey" PRIMARY KEY ("user_id")
);
ALTER TABLE "seller_payout_accounts" ADD CONSTRAINT "seller_payout_accounts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
