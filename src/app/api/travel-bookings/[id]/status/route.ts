import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { changeBookingStatus } from "@/server/travel/bookings";

/** POST /api/travel-bookings/:id/status {to: COMPLETED|NO_SHOW|CANCELLED|CONFIRMED, cancelledOn?, reason?, refundOverride?{amount, reason}} */
export const POST = authed<{ id: string }>({ action: "travel_booking:record" }, async ({ req, params, user, ip }) => json(await changeBookingStatus(getDb(), user, params.id, await readJson(req), ip)));
