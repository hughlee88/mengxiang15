import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { revealChangeAccount } from "@/server/partner-changes";

/** POST /api/admin/partner-changes/:id/reveal — ADMIN: full account number before / after (pii_access_logs) */
export const POST = authed<{ id: string }>({ action: "partner_change:review" }, async ({ params, user, ip }) => json(await revealChangeAccount(getDb(), user, params.id, ip)));
