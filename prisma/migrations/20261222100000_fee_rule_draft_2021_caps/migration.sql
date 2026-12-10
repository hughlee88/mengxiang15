-- Owner decision 2026-12-10:
--  1. fee_rule_versions get a DRAFT state. A draft is never "in force": effective_from IS NULL until an ADMIN activates
--     it on the settings screen (POST /api/admin/fee-rules/:version/activate {reason, effectiveFrom?}). Activation is the
--     ONLY update a version row allows (DRAFT → ACTIVE + effective_from + activated_at / activated_by); every other
--     update / delete stays refused (IMMUTABLE_VERSION). Brackets / split rules of a draft stay immutable.
--     Contracts can never reference a draft (DB trigger).
--  2. DATA: a DRAFT version with the national housing brokerage caps of the 공인중개사법 시행규칙 as amended 2021-10-19
--     (주택 매매·교환 / 임대차 등). Every other part (오피스텔 / 그 외 brackets, rent formula, split rules, rounding,
--     remainder party, unresolved-share rule, officetel area) is copied from the version in force. It is NOT applied:
--     the owner compares it with the 제주특별자치도 조례 and activates it on the admin fee-rule screen.
-- Non-destructive: new enum / nullable columns; existing rows become ACTIVE with their effective_from unchanged.
-- Existing migrations that pick "the version in force" by effective_from <= NOW() never see a draft (NULL).

CREATE TYPE "FeeRuleVersionStatus" AS ENUM ('DRAFT', 'ACTIVE');

ALTER TABLE "fee_rule_versions" ADD COLUMN "status" "FeeRuleVersionStatus" NOT NULL DEFAULT 'ACTIVE';
ALTER TABLE "fee_rule_versions" ADD COLUMN "activated_at" TIMESTAMP(3);
ALTER TABLE "fee_rule_versions" ADD COLUMN "activated_by" TEXT;
ALTER TABLE "fee_rule_versions" ALTER COLUMN "effective_from" DROP NOT NULL;
ALTER TABLE "fee_rule_versions" ADD CONSTRAINT "fee_rule_versions_draft_chk" CHECK (("status" = 'DRAFT') = ("effective_from" IS NULL));

-- ── guard: immutable, except the one-way activation of a draft ──
CREATE OR REPLACE FUNCTION "m15_fee_rule_version_guard"() RETURNS trigger AS $$
DECLARE
  free text[] := ARRAY['status', 'effective_from', 'activated_at', 'activated_by'];
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."status" = 'DRAFT' AND NEW."status" = 'ACTIVE'
     AND NEW."effective_from" IS NOT NULL AND NEW."activated_at" IS NOT NULL AND NEW."activated_by" IS NOT NULL
     AND (to_jsonb(NEW) - free) = (to_jsonb(OLD) - free) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'IMMUTABLE_VERSION: % rows cannot be % (create a new version instead; only a DRAFT can be activated)', TG_TABLE_NAME, lower(TG_OP)
    USING ERRCODE = 'check_violation';
END $$ LANGUAGE plpgsql;

DROP TRIGGER "fee_rule_versions_immutable" ON "fee_rule_versions";
CREATE TRIGGER "fee_rule_versions_immutable" BEFORE UPDATE OR DELETE ON "fee_rule_versions" FOR EACH ROW EXECUTE FUNCTION "m15_fee_rule_version_guard"();

-- ── guard: contracts never use a draft ──
CREATE OR REPLACE FUNCTION "m15_contract_fee_rule_active"() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "fee_rule_versions" v WHERE v."id" = NEW."fee_rule_version_id" AND v."status" = 'DRAFT') THEN
    RAISE EXCEPTION 'DRAFT_FEE_RULE: contracts cannot use a draft fee rule version' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "contracts_fee_rule_active" BEFORE INSERT ON "contracts" FOR EACH ROW EXECUTE FUNCTION "m15_contract_fee_rule_active"();

-- ── DATA: draft with the 2021-10-19 national housing caps ──
-- Rates are 상한요율 (bp), caps 한도액 (원), bounds [min, max). negotiable = false (같은 방식: 기존 비협의 구간).
DO $$
DECLARE
  cur  "fee_rule_versions"%ROWTYPE;
  vid  text := 'frv_draft_20211019_national';
  vno  int;
BEGIN
  SELECT * INTO cur FROM "fee_rule_versions"
    WHERE "status" = 'ACTIVE' AND "effective_from" <= (NOW() AT TIME ZONE 'UTC')
    ORDER BY "effective_from" DESC, "version" DESC LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'fee_rule_draft_2021_caps: no fee rule version in force'; END IF;
  SELECT COALESCE(MAX("version"), 0) + 1 INTO vno FROM "fee_rule_versions";

  INSERT INTO "fee_rule_versions" ("id", "version", "status", "effective_from", "changed_by", "reason",
    "rent_monthly_multiplier", "rent_fallback_multiplier", "rent_fallback_threshold", "annual_rent_divisor", "officetel_max_area_m2", "note",
    "rounding_mode", "rounding_unit", "remainder_party_type_id", "unresolved_share_to")
  VALUES (vid, vno, 'DRAFT', NULL, NULL,
    '초안: 주택 중개보수 상한을 2021-10-19 개정 공인중개사법 시행규칙 표로 바꿈 (그 외 항목은 v' || cur."version" || '와 같음)',
    cur."rent_monthly_multiplier", cur."rent_fallback_multiplier", cur."rent_fallback_threshold", cur."annual_rent_divisor", cur."officetel_max_area_m2",
    '2021-10-19 개정 시행규칙 기준 — 제주 조례 원문 대조 후 적용',
    cur."rounding_mode", cur."rounding_unit", cur."remainder_party_type_id", cur."unresolved_share_to");

  INSERT INTO "fee_brackets" ("id", "version_id", "property_class", "deal_kind", "min_amount", "max_amount", "rate_bp", "cap_amount", "negotiable", "note") VALUES
    (vid || '_hs_1', vid, 'HOUSING', 'SALE',           0,   50000000, 60, 250000, false, '주택 매매·교환 5천만 원 미만'),
    (vid || '_hs_2', vid, 'HOUSING', 'SALE',    50000000,  200000000, 50, 800000, false, '주택 매매·교환 5천만~2억 원 미만'),
    (vid || '_hs_3', vid, 'HOUSING', 'SALE',   200000000,  900000000, 40,   NULL, false, '주택 매매·교환 2억~9억 원 미만'),
    (vid || '_hs_4', vid, 'HOUSING', 'SALE',   900000000, 1200000000, 50,   NULL, false, '주택 매매·교환 9억~12억 원 미만'),
    (vid || '_hs_5', vid, 'HOUSING', 'SALE',  1200000000, 1500000000, 60,   NULL, false, '주택 매매·교환 12억~15억 원 미만'),
    (vid || '_hs_6', vid, 'HOUSING', 'SALE',  1500000000,       NULL, 70,   NULL, false, '주택 매매·교환 15억 원 이상'),
    (vid || '_hl_1', vid, 'HOUSING', 'LEASE',          0,   50000000, 50, 200000, false, '주택 임대차 등 5천만 원 미만'),
    (vid || '_hl_2', vid, 'HOUSING', 'LEASE',   50000000,  100000000, 40, 300000, false, '주택 임대차 등 5천만~1억 원 미만'),
    (vid || '_hl_3', vid, 'HOUSING', 'LEASE',  100000000,  600000000, 30,   NULL, false, '주택 임대차 등 1억~6억 원 미만'),
    (vid || '_hl_4', vid, 'HOUSING', 'LEASE',  600000000, 1200000000, 40,   NULL, false, '주택 임대차 등 6억~12억 원 미만'),
    (vid || '_hl_5', vid, 'HOUSING', 'LEASE', 1200000000, 1500000000, 50,   NULL, false, '주택 임대차 등 12억~15억 원 미만'),
    (vid || '_hl_6', vid, 'HOUSING', 'LEASE', 1500000000,       NULL, 60,   NULL, false, '주택 임대차 등 15억 원 이상');

  -- 오피스텔 / 그 외: unchanged copies of the version in force
  INSERT INTO "fee_brackets" ("id", "version_id", "property_class", "deal_kind", "min_amount", "max_amount", "rate_bp", "cap_amount", "negotiable", "note")
  SELECT vid || '_' || b."id", vid, b."property_class", b."deal_kind", b."min_amount", b."max_amount", b."rate_bp", b."cap_amount", b."negotiable", b."note"
  FROM "fee_brackets" b WHERE b."version_id" = cur."id" AND b."property_class" <> 'HOUSING';

  INSERT INTO "fee_split_rules" ("id", "version_id", "deal_kind", "payer_side", "party_type_id", "ratio_bp", "sort")
  SELECT vid || '_' || r."id", vid, r."deal_kind", r."payer_side", r."party_type_id", r."ratio_bp", r."sort"
  FROM "fee_split_rules" r WHERE r."version_id" = cur."id";
END $$;
