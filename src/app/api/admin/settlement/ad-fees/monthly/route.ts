import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { contentDisposition } from "@/server/raw/sniff";
import { monthlyAdFeeCsv, monthlyAdFeeDetailCsv, monthlyAdFeeSummary } from "@/server/settlement/ad-fee";

/**
 * GET /api/admin/settlement/ad-fees/monthly?from=YYYY-MM&to=YYYY-MM[&format=csv] — ADMIN: 월별 광고료 합계 (세금계산서용),
 * per office per month (basis: KST month the contract was confirmed). format=csv downloads the same rows; format=csv-detail
 * one row per contract.
 */
export const GET = authed({ action: "settlement:manage" }, async ({ req, user }) => {
  const q = Object.fromEntries(req.nextUrl.searchParams);
  const s = await monthlyAdFeeSummary(getDb(), user, q);
  if (q.format !== "csv" && q.format !== "csv-detail") return json({ ...s, details: undefined });
  const csv = q.format === "csv-detail" ? monthlyAdFeeDetailCsv(s) : monthlyAdFeeCsv(s);
  return new Response(csv.body, {
    status: 200,
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": contentDisposition(csv.filename),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
});
