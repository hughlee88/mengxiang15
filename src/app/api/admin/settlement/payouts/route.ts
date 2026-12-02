import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { listPayouts } from "@/server/settlement/payouts";

/** GET /api/admin/settlement/payouts?month=YYYY-MM — ADMIN: payouts of the month, closing, shares not in a payout */
export const GET = authed({ action: "settlement:manage" }, async ({ req }) => json(await listPayouts(getDb(), { month: req.nextUrl.searchParams.get("month") ?? undefined })));
