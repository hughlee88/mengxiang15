import { z } from "zod";
import { authed, json } from "@/server/http";
import { listRawAssets, uploadRawAsset } from "@/server/raw/service";

type P = { id: string };

const putQuery = z.object({
  /** original file name (URL-encoded) */
  name: z.string().max(1000).optional(),
  /** listing (default) = 원본 자료; contract = 계약서 사본 (document only, private) */
  purpose: z.enum(["listing", "contract"]).optional(),
  /** "document" marks an image as a paper scan (법정 표시 서류) */
  kind: z.enum(["document"]).optional(),
  note: z.string().max(500).optional(),
});

/**
 * PUT /api/listings/:id/raw?name=<urlencoded>[&purpose=contract][&kind=document] — body = the raw file (one per
 * request; Content-Type + Content-Length recommended). Streamed to storage; type from magic bytes.
 * 201 { asset, duplicate:false } | 200 { asset, duplicate:true[, revived:true] } (same sha256 already uploaded for this listing;
 * revived = an archived original (원본 보관) was re-imported and restored)
 */
export const PUT = authed<P>({ action: "listing:raw" }, async ({ req, params, user, ip }) => {
  const q = putQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
  const lenHeader = req.headers.get("content-length");
  const len = lenHeader !== null && /^\d+$/.test(lenHeader) ? Number(lenHeader) : null;
  const r = await uploadRawAsset(
    user,
    params.id,
    { body: req.body, name: q.name ?? null, contentLength: len, contentType: req.headers.get("content-type"), purpose: q.purpose, kindHint: q.kind ?? null, note: q.note },
    ip,
  );
  return json(r, { status: r.duplicate ? 200 : 201 });
});

const getQuery = z.object({
  purpose: z.enum(["listing", "contract"]).optional(),
  includeDiscarded: z.enum(["0", "1"]).optional(),
});

/** GET /api/listings/:id/raw[?purpose=contract][&includeDiscarded=1] — ADMIN / BROKER (own office) */
export const GET = authed<P>({ action: "listing:raw" }, async ({ req, params, user }) => {
  const q = getQuery.parse(Object.fromEntries(req.nextUrl.searchParams));
  return json(await listRawAssets(user, params.id, { purpose: q.purpose, includeDiscarded: q.includeDiscarded === "1" }));
});
