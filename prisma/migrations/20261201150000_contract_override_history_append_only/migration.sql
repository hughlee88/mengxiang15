-- contract_override_history is the legal/settlement evidence of every per-contract exception (HANDOFF 3.6 A-5,
-- 4장 2번). It is append-only: rows may be INSERTed, never UPDATEd or DELETEd (audit finding F2, 2026-12-01).
-- Same style as the version-immutability triggers of 20261201090000_revenue_split_flexible.

CREATE OR REPLACE FUNCTION "m15_reject_history_mutation"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'IMMUTABLE_HISTORY: % rows cannot be % (history is append-only)', TG_TABLE_NAME, lower(TG_OP)
    USING ERRCODE = 'check_violation';
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "contract_override_history_append_only" BEFORE UPDATE OR DELETE ON "contract_override_history" FOR EACH ROW EXECUTE FUNCTION "m15_reject_history_mutation"();
