import { authed, json } from "@/server/http";
import { listOutbox } from "@/server/notify/outbox";

/** GET /api/admin/outbox — ADMIN; latest notifications with rendered text + driver state. ?status=&channel=&take=&before=<id> */
export const GET = authed({ action: "outbox:read" }, async ({ req, user, ip }) => {
  return json(await listOutbox(user, Object.fromEntries(req.nextUrl.searchParams), ip));
});
