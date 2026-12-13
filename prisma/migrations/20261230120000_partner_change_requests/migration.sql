-- Owner decision 2026-12-13: partners (QR store, broker office, travel agency, direct seller) propose changes to their
-- own business info / payout account; ADMIN approves (applied then) or rejects with a reason. Additive only.
CREATE TYPE "PartnerChangeTarget" AS ENUM ('STORE', 'OFFICE', 'AGENCY', 'SELLER');
CREATE TYPE "PartnerChangeStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

CREATE TABLE "partner_change_requests" (
  "id" TEXT NOT NULL,
  "target_type" "PartnerChangeTarget" NOT NULL,
  "target_id" TEXT NOT NULL,
  "proposed" JSONB NOT NULL,
  "requested_by" TEXT NOT NULL,
  "status" "PartnerChangeStatus" NOT NULL DEFAULT 'PENDING',
  "decided_by" TEXT,
  "decided_at" TIMESTAMP(3),
  "reason" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "partner_change_requests_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "partner_change_requests_reject_reason" CHECK ("status" <> 'REJECTED' OR ("reason" IS NOT NULL AND length(btrim("reason")) > 0))
);

CREATE INDEX "partner_change_requests_target_type_target_id_created_at_idx" ON "partner_change_requests"("target_type", "target_id", "created_at");
CREATE INDEX "partner_change_requests_status_created_at_idx" ON "partner_change_requests"("status", "created_at");
-- at most one PENDING request per target (a new submission updates it)
CREATE UNIQUE INDEX "partner_change_requests_one_pending" ON "partner_change_requests"("target_type", "target_id") WHERE "status" = 'PENDING';
