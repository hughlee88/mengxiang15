-- Initial business settings (HANDOFF 3.6, 4장 — owner-confirmed 2026-11-28).
-- These are DATA, not code: change them through /api/admin/settings (a new row with a later
-- effective_from is inserted; old rows are kept as history). Do not UPDATE these rows.
-- Ratios are integers: per-mille (1/1000) for splits, basis points (1/10000) for rates. Money in 원.

INSERT INTO "settings" ("id", "key", "value", "effective_from", "changed_by", "reason") VALUES
  ('set_init_fee_split_tenant',   'fee.split.tenant',         '{"BROKER":400,"PLATFORM":400,"STORE":60,"INTERPRETER":140}', '2026-01-01T00:00:00Z', NULL, 'HANDOFF 3.6 임차인 측 4:4:0.6:1.4'),
  ('set_init_fee_split_landlord', 'fee.split.landlord',       '{"BROKER":600,"PLATFORM":400}',                              '2026-01-01T00:00:00Z', NULL, 'HANDOFF 3.6 임대인 측 6:4'),
  ('set_init_incentive_consult',  'incentive.consult.amount', '10000',                                                      '2026-01-01T00:00:00Z', NULL, 'HANDOFF 2.3 상담 진행 건당 10,000원'),
  ('set_init_incentive_min',      'incentive.min.amount',     '10000',                                                      '2026-01-01T00:00:00Z', NULL, 'HANDOFF 4.1 최소 보장 10,000원'),
  ('set_init_platform_fee',       'commerce.platformFee.bp',  '1000',                                                       '2026-01-01T00:00:00Z', NULL, 'HANDOFF 4.3 쇼핑·여행 10% (부가세 별도)'),
  ('set_init_vat',                'commerce.vat.bp',          '1000',                                                       '2026-01-01T00:00:00Z', NULL, '부가세 10%'),
  ('set_init_rent_tx',            'rent.txAmount',            '{"monthlyMultiplier":100,"fallbackMultiplier":70,"fallbackThreshold":50000000}', '2026-01-01T00:00:00Z', NULL, 'HANDOFF 3.6 거래금액 산정'),
  ('set_init_rent_max',           'listing.rent.maxCount',    '100',                                                        '2026-01-01T00:00:00Z', NULL, 'HANDOFF 3.1 임대 매물 최대 100건'),
  ('set_init_video_max',          'media.video.maxSeconds',   '40',                                                         '2026-01-01T00:00:00Z', NULL, 'HANDOFF 2.9 동영상 최대 40초'),
  ('set_init_reminder',           'inquiry.reminder.minutes', '15',                                                         '2026-01-01T00:00:00Z', NULL, 'HANDOFF 2.4 15분 무응답 재알림'),
  ('set_init_payout_due',         'payout.dueDay',            '5',                                                          '2026-01-01T00:00:00Z', NULL, 'HANDOFF 2.3 익월 5일 이전 지급'),
  ('set_init_consent_version',    'consent.currentVersion',   '"2026-12-v1"',                                               '2026-01-01T00:00:00Z', NULL, '개인정보 동의 문구 초판')
ON CONFLICT ("key", "effective_from") DO NOTHING;

INSERT INTO "feature_flags" ("key", "enabled", "description", "updated_at") VALUES
  ('stats', false, 'W4 통계 화면 (출시 후 패치 가능)', NOW()),
  ('mypage', false, 'W4 고객 마이페이지 (출시 후 패치 가능)', NOW()),
  ('autoTranslate', false, 'W3 자동 번역', NOW())
ON CONFLICT ("key") DO NOTHING;
