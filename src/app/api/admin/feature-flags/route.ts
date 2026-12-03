import { authed, json } from "@/server/http";
import { listFeatureFlags } from "@/server/flags";

/** GET /api/admin/feature-flags — ADMIN: 기능 켜기/끄기 상태 */
export const GET = authed({ action: "settings:read" }, async ({ user }) => json(await listFeatureFlags(user)));
