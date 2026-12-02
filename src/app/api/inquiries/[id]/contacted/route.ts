import { authed, json } from "@/server/http";
import { markContacted } from "@/server/inquiries/service";

/** POST /api/inquiries/:id/contacted — "연락함" (first response; NEW → CONTACTED). Idempotent. → detail */
export const POST = authed<{ id: string }>({ action: "inquiry:update" }, async ({ params, user, ip }) => json(await markContacted(user, params.id, ip)));
