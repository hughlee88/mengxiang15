import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { adminSettlementContract } from "@/server/settlement/reports";

/** GET /api/admin/settlement/contracts/:id — ADMIN: one contract's fees, shares, override + history */
export const GET = authed<{ id: string }>({ action: "settlement:manage" }, async ({ params, user }) => json(await adminSettlementContract(getDb(), user, params.id)));
