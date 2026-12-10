-- 여행 예약 결과 입력 필요 notice (owner decision 2026-12-10): a booking still CONFIRMED after its service date gets a
-- daily TRAVEL_RESULT_NEEDED_V1 notice instead of the commission-overdue notice. Additive only.
ALTER TABLE "travel_bookings" ADD COLUMN "result_notified_on" DATE;

CREATE INDEX "travel_bookings_status_service_date_idx" ON "travel_bookings"("status", "service_date");
