-- 계약 내용 제출 (broker) → ADMIN 확인 → Contract (fee rule snapshot at confirm time).

-- CreateEnum
CREATE TYPE "ContractSubmissionStatus" AS ENUM ('SUBMITTED', 'CONFIRMED', 'REJECTED');

-- CreateTable
CREATE TABLE "contract_submissions" (
    "id" TEXT NOT NULL,
    "inquiry_id" TEXT NOT NULL,
    "listing_id" TEXT NOT NULL,
    "office_id" TEXT NOT NULL,
    "submitted_by" TEXT NOT NULL,
    "deal_kind" "FeeDealKind" NOT NULL,
    "contract_date" DATE NOT NULL,
    "deposit" BIGINT,
    "monthly_rent" BIGINT,
    "sale_price" BIGINT,
    "lease_start" DATE,
    "lease_end" DATE,
    "payment_completed_at" TIMESTAMP(3),
    "document_raw_asset_id" TEXT,
    "note" TEXT NOT NULL DEFAULT '',
    "status" "ContractSubmissionStatus" NOT NULL DEFAULT 'SUBMITTED',
    "reviewed_by" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "reject_reason" TEXT,
    "contract_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "contract_submissions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "contract_submissions_inquiry_id_key" ON "contract_submissions"("inquiry_id");
CREATE UNIQUE INDEX "contract_submissions_contract_id_key" ON "contract_submissions"("contract_id");
CREATE INDEX "contract_submissions_status_created_at_idx" ON "contract_submissions"("status", "created_at");
CREATE INDEX "contract_submissions_office_id_idx" ON "contract_submissions"("office_id");
CREATE INDEX "contract_submissions_listing_id_idx" ON "contract_submissions"("listing_id");

-- AddForeignKey
ALTER TABLE "contract_submissions" ADD CONSTRAINT "contract_submissions_inquiry_id_fkey" FOREIGN KEY ("inquiry_id") REFERENCES "inquiries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "contract_submissions" ADD CONSTRAINT "contract_submissions_listing_id_fkey" FOREIGN KEY ("listing_id") REFERENCES "listings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "contract_submissions" ADD CONSTRAINT "contract_submissions_document_raw_asset_id_fkey" FOREIGN KEY ("document_raw_asset_id") REFERENCES "raw_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "contract_submissions" ADD CONSTRAINT "contract_submissions_contract_id_fkey" FOREIGN KEY ("contract_id") REFERENCES "contracts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- integrity (mirrors src/server/contracts/validate.ts)
ALTER TABLE "contract_submissions" ADD CONSTRAINT "contract_submissions_values_chk" CHECK (
  ("deposit" IS NULL OR "deposit" >= 0) AND ("monthly_rent" IS NULL OR "monthly_rent" >= 0) AND ("sale_price" IS NULL OR "sale_price" >= 0)
  AND ("deal_kind" <> 'SALE' OR "sale_price" IS NOT NULL)
  AND ("deal_kind" <> 'LEASE' OR ("deposit" IS NOT NULL AND "lease_start" IS NOT NULL AND "lease_end" IS NOT NULL))
  AND ("lease_start" IS NULL OR "lease_end" IS NULL OR "lease_end" > "lease_start")
  AND ("status" <> 'REJECTED' OR ("reject_reason" IS NOT NULL AND length(btrim("reject_reason")) > 0))
  AND ("status" = 'SUBMITTED' OR ("reviewed_by" IS NOT NULL AND "reviewed_at" IS NOT NULL))
  AND ("status" <> 'CONFIRMED' OR "contract_id" IS NOT NULL));
