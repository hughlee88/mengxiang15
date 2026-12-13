-- Owner decisions 2026-12-13. Additive only.
-- 1) 기억 안 남 (记不清) store choice → most recently scanned store
ALTER TYPE "AttributionMethod" ADD VALUE IF NOT EXISTS 'CUSTOMER_UNSURE';

-- 2) reference exchange rate for customer prices (0 = no CNY reference shown; ADMIN sets it in 설정). The official WeChat ID
--    shown after an inquiry is the existing business.info customerWechat (사업자 정보) — no new setting.
INSERT INTO "settings" ("id", "key", "value", "effective_from", "changed_by", "reason") VALUES
  ('set_init_display_krw_per_cny', 'display.krwPerCny', '0', '2026-01-01T00:00:00Z', NULL, '참고 환율 (0 = 위안 표시 안 함, 2026-12-13 결정)')
ON CONFLICT DO NOTHING;

-- 3) 고객 '내 페이지' 켜기 (2026-12-13 결정)
UPDATE "feature_flags" SET "enabled" = true, "updated_at" = NOW() WHERE "key" = 'mypage';
