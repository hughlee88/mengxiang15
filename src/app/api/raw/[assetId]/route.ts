import { authed, json } from "@/server/http";
import { authorizeRawDownload, deleteRawAsset } from "@/server/raw/service";
import { contentDisposition } from "@/server/raw/sniff";
import { streamStoredObject } from "@/server/stream-file";

type P = { assetId: string };

/**
 * GET /api/raw/:assetId[?inline=1] — download an original (ADMIN / BROKER of the listing's office; INTERPRETER never).
 * Documents and contract copies are PII-logged. Range supported (large videos).
 */
export const GET = authed<P>({ action: "listing:raw" }, async ({ req, params, user, ip }) => {
  const a = await authorizeRawDownload(user, params.assetId, ip);
  const inline = req.nextUrl.searchParams.get("inline") === "1";
  return streamStoredObject(req, a.storageKey, {
    "content-type": a.mime,
    "content-disposition": contentDisposition(a.originalName, inline),
    "cache-control": "private, no-store",
  });
});

/** DELETE /api/raw/:assetId — uploader or ADMIN, only while status = uploaded (→ discarded, file removed) */
export const DELETE = authed<P>({ action: "listing:raw" }, async ({ params, user, ip }) => json(await deleteRawAsset(user, params.assetId, ip)));
