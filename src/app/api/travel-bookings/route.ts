import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { createBooking, listBookings } from "@/server/travel/bookings";

/** GET /api/travel-bookings?agencyId&month=YYYY-MM&status&commission=awaiting|partial|paid|unpaid|overdue|provisional|none — ADMIN all; AGENCY own agency (agencyId filter: ADMIN) */
export const GET = authed({ action: "travel_booking:read" }, async ({ req, user }) => json(await listBookings(getDb(), user, Object.fromEntries(req.nextUrl.searchParams))));

/** POST /api/travel-bookings {inquiryId, serviceDate, people, amount, paymentReceivedOn, memo?} — 예약 확정 (AGENCY own travel inquiry / ADMIN) → 201 */
export const POST = authed({ action: "travel_booking:record" }, async ({ req, user, ip }) => json(await createBooking(getDb(), user, await readJson(req), ip), { status: 201 }));
