import { accountLimitUsage } from "@/server/account-limits";
import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";

/** GET /api/admin/account-limits — ADMIN: 계정 수 한도(설정값)와 현재 사용 수 */
export const GET = authed({ action: "user:manage" }, async () => json(await accountLimitUsage(getDb())));
