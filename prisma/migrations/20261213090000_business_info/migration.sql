-- 사업자 정보 (platform operator info, 전자상거래법 표시 사항 · 개인정보 보호책임자).
-- The setting starts as an EMPTY object: real values are entered by ADMIN in /admin/settings → 사업자 정보
-- (this repository is public — no company / person data in migrations). Until then the customer footer shows no
-- business block and `check:ready` reports "사업자 정보 미입력".
INSERT INTO "settings" ("id", "key", "value", "effective_from", "changed_by", "reason") VALUES
  ('set_init_business_info', 'business.info', '{}', '2026-01-01T00:00:00Z', NULL, '초기값: 비어 있음 (운영자가 설정 화면에서 입력)')
ON CONFLICT ("key", "effective_from") DO NOTHING;

-- 중개사무소: reg_no stays the 중개사무소 개설등록번호 (legal display). Optional staff-only 사업자등록번호 and 과세 유형
-- (간이과세자 → contract submissions default brokerVatIncluded = false).
CREATE TYPE "BrokerVatType" AS ENUM ('GENERAL', 'SIMPLIFIED');

ALTER TABLE "broker_offices"
  ADD COLUMN "biz_reg_no" TEXT,
  ADD COLUMN "vat_type" "BrokerVatType";
