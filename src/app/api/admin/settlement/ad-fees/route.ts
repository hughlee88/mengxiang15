import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { listAdFees } from "@/server/settlement/ad-fee";

/** GET /api/admin/settlement/ad-fees?status=awaiting|received&from&to — ADMIN: 광고료 입금 대기 / 입금 확인 목록 */
export const GET = authed({ action: "settlement:manage" }, async ({ req, user }) => json(await listAdFees(getDb(), user, Object.fromEntries(req.nextUrl.searchParams))));
