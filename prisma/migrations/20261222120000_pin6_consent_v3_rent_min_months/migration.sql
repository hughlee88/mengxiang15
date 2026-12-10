-- Owner decisions 2026-12-10 (non-destructive):
--  (1) users.must_change_pin — customer PINs are now exactly 6 digits. The length of an existing PIN cannot be read
--      from its hash, so every existing customer with a PIN is flagged: login keeps working with the old PIN, then a
--      new 6-digit PIN must be set before any customer API can be used (cleared by POST /api/auth/customer/pin).
--  (2) inquiries.consent_text — which per-kind consent text the customer agreed to (null = before 2026-12-v3).
--  (3) settings: consent.currentVersion → 2026-12-v3 (per-kind consent texts: shop / ad / ask / sell / estate /
--      land report / platform tour now name exactly what is collected and who receives it).
--  (4) rent listings: the minimum rental period (min_months) is required to submit / approve. No schema change; existing
--      approved listings are not touched (they stay public).

ALTER TABLE "users" ADD COLUMN "must_change_pin" BOOLEAN NOT NULL DEFAULT false;
UPDATE "users" SET "must_change_pin" = true WHERE "role" = 'CUSTOMER' AND "pin_hash" IS NOT NULL;

ALTER TABLE "inquiries" ADD COLUMN "consent_text" TEXT;

INSERT INTO "settings" ("id", "key", "value", "effective_from", "changed_by", "reason") VALUES
  ('set_consent_version_v3', 'consent.currentVersion', '"2026-12-v3"', '2026-12-10T00:00:00Z', NULL, '문의 종류별 개인정보 동의 문구 (수집 항목·제공 대상을 종류마다 정확히 표시, 사업자 결정 2026-12-10)')
ON CONFLICT ("key", "effective_from") DO NOTHING;
