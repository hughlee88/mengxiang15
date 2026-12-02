import { ApiError, authed } from "@/server/http";
import { getDb } from "@/server/db";
import { QR } from "@/server/config";
import { qrCardsPdf } from "@/server/qr/render";
import { pdfResponse } from "@/server/qr/http";

/**
 * GET /api/admin/stores/qr.pdf?ids=a,b,c  — ADMIN; one A6 page per store in code order (max QR.BULK_MAX).
 * GET /api/admin/stores/qr.pdf?status=ACTIVE — all ACTIVE stores.
 */
export const GET = authed({ action: "store:manage" }, async ({ req }) => {
  const sp = req.nextUrl.searchParams;
  const ids = (sp.get("ids") ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const allActive = sp.get("status") === "ACTIVE";
  if (!ids.length && !allActive) throw new ApiError(400, "IDS_REQUIRED", "ids=… 또는 status=ACTIVE 가 필요합니다.");
  if (ids.length > QR.BULK_MAX) throw new ApiError(400, "TOO_MANY", `한 번에 최대 ${QR.BULK_MAX}곳까지 출력합니다.`);
  const stores = await getDb().store.findMany({
    where: ids.length ? { id: { in: ids } } : { status: "ACTIVE" },
    select: { id: true, code: true, name: true, nameZh: true },
    orderBy: { code: "asc" },
    take: QR.BULK_MAX + 1,
  });
  if (!stores.length) throw new ApiError(404, "NOT_FOUND", "매장이 없습니다.");
  if (stores.length > QR.BULK_MAX) throw new ApiError(400, "TOO_MANY", `한 번에 최대 ${QR.BULK_MAX}곳까지 출력합니다.`);
  if (ids.length && stores.length !== new Set(ids).size) throw new ApiError(404, "NOT_FOUND", "없는 매장이 포함되어 있습니다.", { missing: ids.filter((i) => !stores.some((s) => s.id === i)) });
  return pdfResponse(await qrCardsPdf(stores), `qr-cards-${stores.length}.pdf`);
});
