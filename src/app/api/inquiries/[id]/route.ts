import { authed, json, readJson } from "@/server/http";
import { getInquiry, patchInquiry } from "@/server/inquiries/service";

type P = { id: string };

/** GET /api/inquiries/:id — detail incl. wechatId / name / phone (pii_access_logs). 404 when out of scope. */
export const GET = authed<P>({ action: "inquiry:read" }, async ({ params, user, ip }) => json(await getInquiry(user, params.id, ip)));

/** PATCH /api/inquiries/:id {status?, consulted?, staffMemo?, note?} → detail */
export const PATCH = authed<P>({ action: "inquiry:update" }, async ({ req, params, user, ip }) => json(await patchInquiry(user, params.id, await readJson(req), ip)));
