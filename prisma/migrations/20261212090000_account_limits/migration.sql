-- 계정 수 한도 (HANDOFF 2.5): 공인중개사 최대 3개 사무소 × (대표 1 + 직원 1), 통역원 최대 10명.
-- Data only (no schema change). Enforced in src/server/offices.ts / src/server/users.ts; ADMIN can change them via
-- /api/admin/settings (new version row, like every other setting).
INSERT INTO "settings" ("id", "key", "value", "effective_from", "changed_by", "reason") VALUES
  ('set_init_max_offices',        'account.maxOffices',          '3',  '2026-01-01T00:00:00Z', NULL, 'HANDOFF 2.5: 공인중개사 최대 3개 사무소'),
  ('set_init_max_brokers_office', 'account.maxBrokersPerOffice', '2',  '2026-01-01T00:00:00Z', NULL, 'HANDOFF 2.5: 사무소당 대표 1 + 직원 1'),
  ('set_init_max_interpreters',   'account.maxInterpreters',     '10', '2026-01-01T00:00:00Z', NULL, 'HANDOFF 2.5: 통역원 최대 10명')
ON CONFLICT ("key", "effective_from") DO NOTHING;
