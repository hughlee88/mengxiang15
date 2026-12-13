import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { previewBookingCommission } from "@/server/travel/preview";

/** POST /api/travel-bookings/preview {inquiryId, people, amount} — 예약 확정 전 플랫폼 수수료 미리 보기 (nothing is saved) */
export const POST = authed({ action: "travel_booking:record" }, async ({ req, user }) => json(await previewBookingCommission(getDb(), user, await readJson(req))));
