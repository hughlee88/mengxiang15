import { authed, json } from "@/server/http";
import { confirmLegal } from "@/server/listings/import";

/** POST /api/listings/:id/confirm-legal — BROKER of the listing's office confirms imported legal particulars → listing */
export const POST = authed<{ id: string }>({ action: "listing:confirm_legal" }, async ({ params, user, ip }) => json(await confirmLegal(user, params.id, ip)));
