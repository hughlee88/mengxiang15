import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { contentDisposition } from "@/server/raw/sniff";
import { csvDocument } from "@/server/csv";
import { listPayouts } from "@/server/settlement/payouts";
import { TRANSFER_CSV_COLUMNS, transferList } from "@/server/settlement/payee-bank";

/**
 * GET /api/admin/settlement/payouts?month=YYYY-MM — ADMIN: payouts of the month, closing, shares not in a payout.
 * &format=transfer-csv: 이체 목록 of the month's PENDING payouts with FULL account numbers (PII-logged per payee).
 */
export const GET = authed({ action: "settlement:manage" }, async ({ req, user, ip }) => {
  const sp = req.nextUrl.searchParams;
  const v = await listPayouts(getDb(), { month: sp.get("month") ?? undefined });
  if (sp.get("format") !== "transfer-csv") return json(v);
  const rows = await transferList(getDb(), user, v.payouts, ip);
  return new Response(csvDocument([TRANSFER_CSV_COLUMNS, ...rows]), {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": contentDisposition(`transfer-list-${v.month}.csv`),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
});
