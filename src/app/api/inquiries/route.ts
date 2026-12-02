import { authed, json } from "@/server/http";
import { listInquiries, parseListQuery } from "@/server/inquiries/service";

/**
 * GET /api/inquiries?status=NEW,CONTACTED&kind&overdue=1&listingNo&storeId&officeId&interpreterId(|none)&from&to&take&cursor
 * ADMIN: all; BROKER: own office; INTERPRETER: assigned only. storeId/officeId/interpreterId filters: ADMIN only.
 * Items carry no personal data (wechatIdMasked only).
 */
export const GET = authed({ action: "inquiry:read" }, async ({ req, user }) => json(await listInquiries(user, parseListQuery(req.nextUrl.searchParams))));
