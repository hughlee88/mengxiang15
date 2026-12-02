import { authed, notFound } from "@/server/http";
import { getDb } from "@/server/db";
import { qrCardsPdf } from "@/server/qr/render";
import { pdfResponse } from "@/server/qr/http";

type P = { id: string };

/** GET /api/admin/stores/:id/qr.pdf — ADMIN; A6 printable card. Header X-QR-CJK-Font: 0 when the server has no CJK font. */
export const GET = authed<P>({ action: "store:manage" }, async ({ params }) => {
  const s = await getDb().store.findUnique({ where: { id: params.id }, select: { code: true, name: true, nameZh: true } });
  if (!s) throw notFound();
  return pdfResponse(await qrCardsPdf([s]), `qr-${s.code}.pdf`);
});
