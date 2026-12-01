-- Contract confirm hardening (settlement audit 2026-12-01, contract submission → ADMIN confirm):
--  1. A legacy contract (no confirmed submission behind it) is REPLACED on confirm by a new row carrying the fee rule
--     snapshot in force at confirm time. The old row stays as history: current_for_inquiry_id → NULL, superseded_at set,
--     and the new row points to it with supersedes_id. "The" contract of an inquiry = current_for_inquiry_id = inquiry_id.
--  2. DB freeze after confirmation (contract_submissions, contracts amounts; superseded rows fully frozen).
--  3. payee_snapshot: payee accounts per party type resolved at creation, immutable.

-- AlterTable
ALTER TABLE "contracts" ADD COLUMN "current_for_inquiry_id" TEXT,
ADD COLUMN "payee_snapshot" JSONB,
ADD COLUMN "superseded_at" TIMESTAMP(3),
ADD COLUMN "supersedes_id" TEXT;

-- existing rows are all live
UPDATE "contracts" SET "current_for_inquiry_id" = "inquiry_id";

-- DropIndex / CreateIndex
DROP INDEX "contracts_inquiry_id_key";
CREATE UNIQUE INDEX "contracts_current_for_inquiry_id_key" ON "contracts"("current_for_inquiry_id");
CREATE UNIQUE INDEX "contracts_supersedes_id_key" ON "contracts"("supersedes_id");
CREATE INDEX "contracts_inquiry_id_idx" ON "contracts"("inquiry_id");

-- AddForeignKey
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_current_for_inquiry_id_fkey" FOREIGN KEY ("current_for_inquiry_id") REFERENCES "inquiries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_supersedes_id_fkey" FOREIGN KEY ("supersedes_id") REFERENCES "contracts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- live ⇔ not superseded; the live marker can only point at its own inquiry; a row cannot supersede itself
ALTER TABLE "contracts" ADD CONSTRAINT "contracts_current_chk" CHECK (
  ("current_for_inquiry_id" IS NULL) = ("superseded_at" IS NOT NULL)
  AND ("current_for_inquiry_id" IS NULL OR "current_for_inquiry_id" = "inquiry_id")
  AND ("supersedes_id" IS NULL OR "supersedes_id" <> "id"));

-- ── contract_submissions: once CONFIRMED only payment_completed_at + reviewer metadata may change ──
CREATE OR REPLACE FUNCTION "m15_freeze_confirmed_submission"() RETURNS trigger AS $$
DECLARE
  allowed text[] := ARRAY['payment_completed_at', 'reviewed_by', 'reviewed_at', 'reject_reason', 'updated_at'];
BEGIN
  IF OLD."status" = 'CONFIRMED' AND (to_jsonb(NEW) - allowed) IS DISTINCT FROM (to_jsonb(OLD) - allowed) THEN
    RAISE EXCEPTION 'IMMUTABLE_CONFIRMED: contract_submissions % is CONFIRMED; only payment_completed_at may change', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "contract_submissions_confirmed_frozen" BEFORE UPDATE ON "contract_submissions" FOR EACH ROW EXECUTE FUNCTION "m15_freeze_confirmed_submission"();

-- ── contracts: payee snapshot frozen; amounts frozen once linked to a confirmed submission; superseded rows frozen ──
CREATE OR REPLACE FUNCTION "m15_freeze_contract_confirmed"() RETURNS trigger AS $$
BEGIN
  IF NEW."payee_snapshot" IS DISTINCT FROM OLD."payee_snapshot" OR NEW."inquiry_id" IS DISTINCT FROM OLD."inquiry_id"
     OR NEW."supersedes_id" IS DISTINCT FROM OLD."supersedes_id" THEN
    RAISE EXCEPTION 'IMMUTABLE_SNAPSHOT: contracts.payee_snapshot / inquiry_id / supersedes_id cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."superseded_at" IS NOT NULL AND (to_jsonb(NEW) - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN
    RAISE EXCEPTION 'IMMUTABLE_SUPERSEDED: contract % was superseded and is history', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW."deal_kind" IS DISTINCT FROM OLD."deal_kind" OR NEW."contract_amount" IS DISTINCT FROM OLD."contract_amount"
      OR NEW."deposit" IS DISTINCT FROM OLD."deposit" OR NEW."monthly_rent" IS DISTINCT FROM OLD."monthly_rent"
      OR NEW."superseded_at" IS DISTINCT FROM OLD."superseded_at" OR NEW."current_for_inquiry_id" IS DISTINCT FROM OLD."current_for_inquiry_id")
     AND EXISTS (SELECT 1 FROM "contract_submissions" s WHERE s."contract_id" = OLD."id" AND s."status" = 'CONFIRMED') THEN
    RAISE EXCEPTION 'IMMUTABLE_CONFIRMED: contract % is linked to a confirmed submission; amounts cannot change', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "contracts_confirmed_frozen" BEFORE UPDATE ON "contracts" FOR EACH ROW EXECUTE FUNCTION "m15_freeze_contract_confirmed"();
