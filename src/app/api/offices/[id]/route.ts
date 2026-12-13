import { authed, json, readJson } from "@/server/http";
import { getOffice, updateOffice } from "@/server/offices";

type P = { id: string };

/** GET /api/offices/:id */
export const GET = authed<P>({ action: "office:read" }, async ({ params, user }) => json(await getOffice(user, params.id)));

/** PATCH /api/offices/:id — ADMIN. BROKER own office → 403 CHANGE_REQUEST_REQUIRED (변경 요청: /api/partner-info) */
export const PATCH = authed<P>({}, async ({ req, params, user, ip }) => json(await updateOffice(user, params.id, await readJson(req), ip)));
