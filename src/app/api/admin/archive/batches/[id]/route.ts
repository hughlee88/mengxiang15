import { authed, json } from "@/server/http";
import { getArchiveBatch } from "@/server/raw/archive";

type P = { id: string };

/** GET /api/admin/archive/batches/:id — state, code (after a completed download), ZIP sha256 (ADMIN) */
export const GET = authed<P>({ action: "archive:manage" }, async ({ params, user }) => json(await getArchiveBatch(user, params.id)));
