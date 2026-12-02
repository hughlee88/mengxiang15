import { after } from "next/server";
import { authed, json, readJson } from "@/server/http";
import { assignInterpreter } from "@/server/inquiries/service";
import { sendPendingNotifications } from "@/server/notify/service";

/** POST /api/inquiries/:id/assign {interpreterId: string|null, note?} — ADMIN only → detail */
export const POST = authed<{ id: string }>({ action: "inquiry:assign" }, async ({ req, params, user, ip }) => {
  const out = await assignInterpreter(user, params.id, await readJson(req), ip);
  after(() => sendPendingNotifications().catch((e) => console.error("[notify] after-assign send failed", e)));
  return json(out);
});
