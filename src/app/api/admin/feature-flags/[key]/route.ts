import { authed, json, readJson } from "@/server/http";
import { setFeatureFlag } from "@/server/flags";

/** PATCH /api/admin/feature-flags/:key { enabled } — ADMIN; audited */
export const PATCH = authed<{ key: string }>({ action: "settings:write" }, async ({ req, params, user, ip }) => json(await setFeatureFlag(user, params.key, await readJson(req), ip)));
