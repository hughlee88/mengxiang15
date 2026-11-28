import { authed, json, readJson, notFound } from "@/server/http";
import { isApiLang } from "@/lib/lang";
import { getOfficeI18n, putOfficeI18n } from "@/server/offices";

type P = { id: string; lang: string };

/** GET /api/offices/:id/i18n/:lang (zh-CN | en) — ADMIN, INTERPRETER, BROKER (own office). Ownership checked in the service. */
export const GET = authed<P>({}, async ({ params, user }) => {
  if (!isApiLang(params.lang)) throw notFound();
  return json(await getOfficeI18n(user, params.id, params.lang));
});

/** PUT /api/offices/:id/i18n/:lang { name, addr, brokerName, reviewStatus?, source? } — ADMIN / INTERPRETER */
export const PUT = authed<P>({ action: "office:i18n:translate" }, async ({ req, params, user, ip }) => {
  if (!isApiLang(params.lang)) throw notFound();
  return json(await putOfficeI18n(user, params.id, params.lang, await readJson(req), ip));
});
