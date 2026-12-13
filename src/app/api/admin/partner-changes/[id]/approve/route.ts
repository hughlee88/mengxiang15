import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { approveChange } from "@/server/partner-changes";

/** POST /api/admin/partner-changes/:id/approve — ADMIN: apply the requested change (one transaction, audited) */
export const POST = authed<{ id: string }>({ action: "partner_change:review" }, async ({ params, user, ip }) => json(await approveChange(getDb(), user, params.id, ip)));
