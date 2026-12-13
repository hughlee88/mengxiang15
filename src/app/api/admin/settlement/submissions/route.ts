import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { pendingContractSubmissions } from "@/server/settlement/ad-fee";

/** GET /api/admin/settlement/submissions — ADMIN: 계약 확인 대기 (contract submissions waiting for confirmation) */
export const GET = authed({ action: "settlement:manage" }, async ({ user }) => json(await pendingContractSubmissions(getDb(), user)));
