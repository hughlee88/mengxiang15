import { authed, json } from "@/server/http";
import { archivableSummary } from "@/server/raw/archive";

/** GET /api/admin/archive/summary — {count, bytes, listings} of originals that could be archived now (dashboard hint; ADMIN) */
export const GET = authed({ action: "archive:manage" }, async ({ user }) => json(await archivableSummary(user)));
