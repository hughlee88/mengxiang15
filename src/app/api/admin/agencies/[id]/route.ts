import { authed, json, readJson } from "@/server/http";
import { getAgency, updateAgency } from "@/server/agencies";

type P = { id: string };

/** GET /api/admin/agencies/:id — ADMIN full view + AGENCY login accounts (PII read logged) */
export const GET = authed<P>({ action: "agency:manage" }, async ({ params, user, ip }) => json(await getAgency(user, params.id, ip)));

/** PATCH /api/admin/agencies/:id — ADMIN */
export const PATCH = authed<P>({ action: "agency:manage" }, async ({ req, params, user, ip }) => json(await updateAgency(user, params.id, await readJson(req), ip)));
