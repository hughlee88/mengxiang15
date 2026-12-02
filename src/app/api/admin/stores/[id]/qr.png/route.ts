import { authed, notFound } from "@/server/http";
import { getDb } from "@/server/db";
import { clampQrSize, qrPng, storeQrTarget } from "@/server/qr/render";

type P = { id: string };

/** GET /api/admin/stores/:id/qr.png?size=512 (128–2048) [&download=1] — ADMIN */
export const GET = authed<P>({ action: "store:manage" }, async ({ req, params }) => {
  const s = await getDb().store.findUnique({ where: { id: params.id }, select: { code: true } });
  if (!s) throw notFound();
  const png = await qrPng(storeQrTarget(s.code), clampQrSize(req.nextUrl.searchParams.get("size") ?? undefined));
  const headers: Record<string, string> = { "content-type": "image/png", "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
  if (req.nextUrl.searchParams.get("download") === "1") headers["content-disposition"] = `attachment; filename="qr-${s.code}.png"`;
  return new Response(png as BodyInit, { headers });
});
