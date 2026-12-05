import { authed } from "@/server/http";
import { startDbBackup } from "@/server/ops/db-backup";
import { contentDisposition } from "@/server/raw/sniff";

/**
 * POST /api/admin/db-backup — streams `pg_dump -Fc` (m15-db-YYYYMMDD-HHmm.dump). Contains all personal data: audit +
 * PII access log, 1 per 10 minutes. 501 PG_DUMP_MISSING when the image has no PostgreSQL client. ADMIN only.
 */
export const POST = authed({ action: "db:backup" }, async ({ user, ip }) => {
  const b = await startDbBackup(user, ip);
  return new Response(b.stream, {
    status: 200,
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": contentDisposition(b.filename),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
});
