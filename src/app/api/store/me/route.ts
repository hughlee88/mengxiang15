import { authed, json } from "@/server/http";
import { getOwnStore } from "@/server/stores/service";

/** GET /api/store/me — STORE: own store profile (bank account masked) */
export const GET = authed({ action: "store:read_own" }, async ({ user }) => json(await getOwnStore(user)));
