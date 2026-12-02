import { authed, json, readJson } from "@/server/http";
import { getStore, updateStore } from "@/server/stores/service";

type P = { id: string };

/** GET /api/admin/stores/:id — ADMIN; full bank / business data → pii_access_logs */
export const GET = authed<P>({ action: "store:manage" }, async ({ params, user, ip }) => json(await getStore(user, params.id, ip)));

/** PATCH /api/admin/stores/:id — ADMIN; `code` cannot be changed */
export const PATCH = authed<P>({ action: "store:manage" }, async ({ req, params, user, ip }) => json(await updateStore(user, params.id, await readJson(req), ip)));
