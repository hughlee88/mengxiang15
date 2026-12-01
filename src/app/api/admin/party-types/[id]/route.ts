import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { deletePartyType, patchPartyType } from "@/server/settlement/party-types";

type P = { id: string };

/** PATCH /api/admin/party-types/:id { nameKo?, active?, sort? } — code/resolver are immutable. ADMIN, audited */
export const PATCH = authed<P>({ action: "feerules:write" }, async ({ req, params, user, ip }) =>
  json(await patchPartyType(getDb(), params.id, await readJson(req), user, ip)),
);

/** DELETE /api/admin/party-types/:id — only never-referenced types (else 409 PARTY_TYPE_IN_USE). ADMIN, audited */
export const DELETE = authed<P>({ action: "feerules:write" }, async ({ params, user, ip }) => {
  await deletePartyType(getDb(), params.id, user, ip);
  return json({ deleted: true });
});
