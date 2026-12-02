import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { closeCommerceMonth } from "@/server/commerce/settlement";

/** POST /api/admin/commerce/settlement/close {month, reopen?} — ADMIN 쇼핑·여행 월 결산. 409 MONTH_ALREADY_CLOSED / MONTH_NOT_ENDED / LATER_MONTH_CLOSED */
export const POST = authed({ action: "orders:manage" }, async ({ req, user, ip }) => json(await closeCommerceMonth(getDb(), user, await readJson(req), ip)));
