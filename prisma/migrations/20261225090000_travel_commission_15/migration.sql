-- Owner decision 2026-12-12: travel-agency commission (= advertising fee) is 15% of the trip price, VAT on top
-- (부가세 별도). Non-destructive: versions are immutable, so this adds
--   1) a new TRAVEL category template version (platform 15%, QR store 0%) used for travel products created from now on;
--   2) a new fee-split version for every existing travel product whose current platform row is a percentage, copying
--      all its rows with the platform row set to 15%. Bookings already confirmed keep their frozen snapshot.
-- Products whose platform row is a fixed amount (FIXED) are left unchanged.

INSERT INTO "fee_split_templates" ("id", "category", "version", "effective_from", "changed_by", "reason")
SELECT 'fst_travel_15', 'TRAVEL', COALESCE(MAX("version"), 0) + 1, now(), NULL, '사업자 결정 2026-12-12: 여행사 수수료 15%(부가세 별도), QR매장 0%'
FROM "fee_split_templates" WHERE "category" = 'TRAVEL';

INSERT INTO "fee_split_template_rows" ("id", "template_id", "party_type_id", "mode", "value_bp", "amount_won", "sort") VALUES
  ('fstr_travel_15_platform', 'fst_travel_15', 'pt_platform', 'PCT', 1500, NULL, 10),
  ('fstr_travel_15_store',    'fst_travel_15', 'pt_store',    'PCT',    0, NULL, 20);

-- current version per travel product (highest effective_from <= now, ties → highest version)
CREATE TEMP TABLE "_tc15_cur" AS
SELECT DISTINCT ON (v."owner_id") v."id" AS "version_id", v."owner_id", v."template_version_id"
FROM "product_fee_split_versions" v
WHERE v."owner_type" = 'TRAVEL_PRODUCT' AND v."effective_from" <= now()
ORDER BY v."owner_id", v."effective_from" DESC, v."version" DESC;

DELETE FROM "_tc15_cur" c
WHERE NOT EXISTS (
  SELECT 1 FROM "product_fee_split_rows" r JOIN "party_types" p ON p."id" = r."party_type_id"
  WHERE r."version_id" = c."version_id" AND p."resolver" = 'PLATFORM' AND r."mode" = 'PCT' AND r."value_bp" <> 1500
);

CREATE TEMP TABLE "_tc15_new" AS
SELECT c."version_id" AS "old_id", 'pfsv_tc15_' || c."owner_id" AS "new_id", c."owner_id",
       (SELECT MAX(x."version") FROM "product_fee_split_versions" x WHERE x."owner_type" = 'TRAVEL_PRODUCT' AND x."owner_id" = c."owner_id") + 1 AS "version"
FROM "_tc15_cur" c;

INSERT INTO "product_fee_split_versions" ("id", "owner_type", "owner_id", "version", "effective_from", "changed_by", "reason", "template_version_id")
SELECT n."new_id", 'TRAVEL_PRODUCT', n."owner_id", n."version", now(), NULL, '사업자 결정 2026-12-12: 여행사 수수료 15%(부가세 별도)', NULL
FROM "_tc15_new" n;

INSERT INTO "product_fee_split_rows" ("id", "version_id", "party_type_id", "account_kind", "account_id", "mode", "value_bp", "amount_won", "sort")
SELECT 'pfsr_tc15_' || r."id", n."new_id", r."party_type_id", r."account_kind", r."account_id", r."mode",
       CASE WHEN p."resolver" = 'PLATFORM' AND r."mode" = 'PCT' THEN 1500 ELSE r."value_bp" END,
       r."amount_won", r."sort"
FROM "_tc15_new" n
JOIN "product_fee_split_rows" r ON r."version_id" = n."old_id"
JOIN "party_types" p ON p."id" = r."party_type_id";

DROP TABLE "_tc15_new";
DROP TABLE "_tc15_cur";
