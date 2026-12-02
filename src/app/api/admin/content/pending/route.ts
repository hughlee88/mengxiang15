import { authed, json } from "@/server/http";
import { approvalQueue } from "@/server/content/service";

/**
 * GET /api/admin/content/pending — ADMIN approval queue across types (SHOP_ITEM, TOUR, TRAVEL_PRODUCT, PARTNER, LISTING),
 * oldest submission first → { items: [{type, id, ref, titleKo, status, submittedAt, owner{kind,id,name}, missingCount, url}], counts }
 */
export const GET = authed({ action: "content:approve" }, async ({ user }) => json(await approvalQueue(user)));
