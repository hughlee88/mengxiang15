import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { myInquiries } from "@/server/commerce/me";

/** GET /api/me/inquiries?lang= — CUSTOMER: own inquiries (re-submit with POST /api/public/inquiries) */
export const GET = authed({ action: "me:history" }, async ({ req, user }) => json(await myInquiries(getDb(), user, Object.fromEntries(req.nextUrl.searchParams))));
