-- 통계 API (GET /api/admin/stats, HANDOFF 2.10): range scans by KST month / year

-- CreateIndex
CREATE INDEX "scans_scanned_at_idx" ON "scans"("scanned_at");

-- CreateIndex
CREATE INDEX "inquiries_created_at_idx" ON "inquiries"("created_at");

-- CreateIndex
CREATE INDEX "inquiries_consulted_at_idx" ON "inquiries"("consulted_at");

-- CreateIndex
CREATE INDEX "orders_paid_at_idx" ON "orders"("paid_at");

-- CreateIndex
CREATE INDEX "contract_submissions_status_contract_date_idx" ON "contract_submissions"("status", "contract_date");
