import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { getBooking, updateBooking } from "@/server/travel/bookings";

type P = { id: string };

/** GET /api/travel-bookings/:id — 404 outside the actor's scope */
export const GET = authed<P>({ action: "travel_booking:read" }, async ({ params, user }) => json(await getBooking(getDb(), user, params.id)));

/** PATCH /api/travel-bookings/:id {serviceDate?, people?, amount?, paymentReceivedOn?, memo?, reason?} — AGENCY until paid; ADMIN (reason after payment) */
export const PATCH = authed<P>({ action: "travel_booking:record" }, async ({ req, params, user, ip }) => json(await updateBooking(getDb(), user, params.id, await readJson(req), ip)));
