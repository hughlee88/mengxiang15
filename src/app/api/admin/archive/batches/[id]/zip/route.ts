import { authed } from "@/server/http";
import { streamArchiveZip } from "@/server/raw/archive";
import { contentDisposition } from "@/server/raw/sniff";

type P = { id: string };

/**
 * POST /api/admin/archive/batches/:id/zip — streams the batch ZIP (stored entries + manifest.csv). POST (form submit)
 * so a cross-site link cannot start it (SameSite=Lax cookies are not sent on cross-site POST). ADMIN only.
 */
export const POST = authed<P>({ action: "archive:manage" }, async ({ params, user, ip }) => {
  const z = await streamArchiveZip(user, params.id, ip);
  const headers = new Headers({
    "content-type": "application/zip",
    "content-disposition": contentDisposition(z.filename),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  if (z.size !== null) headers.set("content-length", String(z.size));
  return new Response(z.stream, { status: 200, headers });
});
