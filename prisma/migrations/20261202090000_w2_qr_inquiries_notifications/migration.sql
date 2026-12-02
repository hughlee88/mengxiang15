-- W2: QR stores (code sequence, photo thumbnail), scan/page-view tracking, inquiries (stay/people validation, staff memo,
-- assignment history, attribution evidence), notification outbox, Korean/English defect notes.

-- ───────────── notifications: outbox columns ─────────────
-- QUEUED → PENDING (same meaning; outbox wording). No rows existed before W2.
ALTER TYPE "NotificationStatus" RENAME VALUE 'QUEUED' TO 'PENDING';
ALTER TABLE "notifications" ALTER COLUMN "status" SET DEFAULT 'PENDING';
ALTER TABLE "notifications" RENAME COLUMN "recipient" TO "address";
ALTER TABLE "notifications"
  ADD COLUMN "dedupe_key" TEXT,
  ADD COLUMN "locked_at" TIMESTAMP(3),
  ADD COLUMN "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN "provider" TEXT,
  ADD COLUMN "provider_message_id" TEXT;
DROP INDEX "notifications_status_created_at_idx";
CREATE UNIQUE INDEX "notifications_dedupe_key_key" ON "notifications"("dedupe_key");
CREATE INDEX "notifications_status_next_attempt_at_idx" ON "notifications"("status", "next_attempt_at");
CREATE INDEX "notifications_recipient_user_id_created_at_idx" ON "notifications"("recipient_user_id", "created_at");

-- ───────────── media: defect notes in Korean / English ─────────────
ALTER TABLE "media" ADD COLUMN "note_ko" TEXT, ADD COLUMN "note_en" TEXT;

-- ───────────── page views / scans ─────────────
ALTER TABLE "page_views" ADD COLUMN "referrer" TEXT;
CREATE INDEX "page_views_visitor_id_at_idx" ON "page_views"("visitor_id", "at");
CREATE INDEX "scans_user_id_scanned_at_idx" ON "scans"("user_id", "scanned_at");

-- ───────────── stores: code sequence (S0001 …), immutable code ─────────────
ALTER TABLE "stores" ADD COLUMN "created_by" TEXT, ADD COLUMN "photo_thumb_key" TEXT;

CREATE SEQUENCE "store_code_seq" AS integer START WITH 1 MINVALUE 1;
-- continue after codes that already exist (dev databases have the seed store S0001)
SELECT setval('store_code_seq', m, true)
FROM (SELECT max(substring("code" FROM 2)::integer) AS m FROM "stores" WHERE "code" ~ '^S[0-9]{1,9}$') x
WHERE m IS NOT NULL;

ALTER TABLE "stores" ADD CONSTRAINT "stores_code_format_chk" CHECK ("code" ~ '^S[0-9]{4,}$');

CREATE OR REPLACE FUNCTION "m15_freeze_store_code"() RETURNS trigger AS $$
BEGIN
  IF NEW."code" IS DISTINCT FROM OLD."code" THEN
    RAISE EXCEPTION 'IMMUTABLE_STORE_CODE: stores.code cannot change (printed on QR cards)' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "stores_code_frozen" BEFORE UPDATE ON "stores" FOR EACH ROW EXECUTE FUNCTION "m15_freeze_store_code"();

-- ───────────── inquiries ─────────────
ALTER TABLE "inquiries"
  ADD COLUMN "consulted_by" TEXT,
  ADD COLUMN "first_response_by" TEXT,
  ADD COLUMN "ip_hash" TEXT,
  ADD COLUMN "over_people" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "staff_memo" TEXT NOT NULL DEFAULT '',
  ADD COLUMN "stay_days" INTEGER,
  ADD COLUMN "stay_months" INTEGER;
ALTER TABLE "inquiries" ADD CONSTRAINT "inquiries_stay_chk" CHECK (("stay_days" IS NULL OR "stay_days" > 0) AND ("stay_months" IS NULL OR "stay_months" > 0));
ALTER TABLE "inquiries" ADD CONSTRAINT "inquiries_people_chk" CHECK ("people" IS NULL OR "people" > 0);
CREATE INDEX "inquiries_target_type_target_id_idx" ON "inquiries"("target_type", "target_id");
CREATE INDEX "inquiries_first_response_at_reminder_sent_at_created_at_idx" ON "inquiries"("first_response_at", "reminder_sent_at", "created_at");

-- Attribution evidence (HANDOFF 4장 2번): the candidate snapshot never changes; the attributed store cannot change once
-- the contract is confirmed (its payees are frozen in contracts.payee_snapshot).
CREATE OR REPLACE FUNCTION "m15_guard_inquiry_attribution"() RETURNS trigger AS $$
BEGIN
  IF NEW."candidate_store_ids" IS DISTINCT FROM OLD."candidate_store_ids" THEN
    RAISE EXCEPTION 'IMMUTABLE_ATTRIBUTION: inquiries.candidate_store_ids is a submission snapshot' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW."store_id" IS DISTINCT FROM OLD."store_id" OR NEW."attribution_method" IS DISTINCT FROM OLD."attribution_method")
     AND EXISTS (SELECT 1 FROM "contract_submissions" s WHERE s."inquiry_id" = NEW."id" AND s."status" = 'CONFIRMED') THEN
    RAISE EXCEPTION 'IMMUTABLE_ATTRIBUTION: attributed store is frozen after contract confirmation' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER "inquiries_attribution_guard" BEFORE UPDATE ON "inquiries" FOR EACH ROW EXECUTE FUNCTION "m15_guard_inquiry_attribution"();

-- attribution changes: append-only evidence (was ON DELETE CASCADE)
ALTER TABLE "inquiry_attribution_changes" DROP CONSTRAINT "inquiry_attribution_changes_inquiry_id_fkey";
ALTER TABLE "inquiry_attribution_changes" ADD CONSTRAINT "inquiry_attribution_changes_inquiry_id_fkey" FOREIGN KEY ("inquiry_id") REFERENCES "inquiries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE TRIGGER "inquiry_attribution_changes_append_only" BEFORE UPDATE OR DELETE ON "inquiry_attribution_changes" FOR EACH ROW EXECUTE FUNCTION "m15_reject_history_mutation"();

-- interpreter assignment history (append-only)
CREATE TABLE "inquiry_assignments" (
    "id" TEXT NOT NULL,
    "inquiry_id" TEXT NOT NULL,
    "from_interpreter_id" TEXT,
    "to_interpreter_id" TEXT,
    "changed_by" TEXT NOT NULL,
    "note" TEXT,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "inquiry_assignments_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "inquiry_assignments_inquiry_id_at_idx" ON "inquiry_assignments"("inquiry_id", "at");
ALTER TABLE "inquiry_assignments" ADD CONSTRAINT "inquiry_assignments_inquiry_id_fkey" FOREIGN KEY ("inquiry_id") REFERENCES "inquiries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE TRIGGER "inquiry_assignments_append_only" BEFORE UPDATE OR DELETE ON "inquiry_assignments" FOR EACH ROW EXECUTE FUNCTION "m15_reject_history_mutation"();

-- ───────────── settings (DATA; change via /api/admin/settings) ─────────────
INSERT INTO "settings" ("id", "key", "value", "effective_from", "changed_by", "reason") VALUES
  ('set_init_scan_dedupe',     'scan.dedupe.minutes',        '30',                '2026-01-01T00:00:00Z', NULL, '같은 방문자·같은 매장 QR 재스캔은 30분 안에는 한 번만 기록'),
  ('set_init_stay_days_month', 'inquiry.stay.daysPerMonth',  '28',                '2026-01-01T00:00:00Z', NULL, 'HANDOFF 3.3 최소 체류 = 최소 개월 × 28일'),
  ('set_init_notify_channels', 'notify.channels',            '["EMAIL","KAKAO"]', '2026-01-01T00:00:00Z', NULL, 'HANDOFF 2.4 알림톡 + 이메일')
ON CONFLICT ("key", "effective_from") DO NOTHING;
