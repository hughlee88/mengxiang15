-- 계약 완료(비공개) listing state (owner decision 2026-12-13). Additive only: a new enum value and two nullable columns.
-- A contracted listing is off every customer screen (public queries read status = 'approved' only) but keeps its
-- approval (approved_at / approved_by) and translations, so "다시 공개" returns it to 'approved' without re-approval.
ALTER TYPE "ListingStatus" ADD VALUE IF NOT EXISTS 'contracted';

ALTER TABLE "listings" ADD COLUMN IF NOT EXISTS "contract_closed_at" TIMESTAMP(3);
ALTER TABLE "listings" ADD COLUMN IF NOT EXISTS "contract_closed_by" TEXT;
