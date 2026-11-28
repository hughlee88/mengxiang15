import { authed, json, readJson } from "@/server/http";
import { patchUser } from "@/server/users";

/** PATCH /api/admin/users/:id { status?, password?, name?, phone?, unlock? } — ADMIN */
export const PATCH = authed<{ id: string }>({ action: "user:manage" }, async ({ req, params, user, ip }) => json(await patchUser(user, params.id, await readJson(req), ip)));
