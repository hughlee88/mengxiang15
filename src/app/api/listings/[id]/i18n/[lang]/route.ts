import { authed, json, readJson, notFound } from "@/server/http";
import { isApiLang } from "@/lib/lang";
import { putListingI18n } from "@/server/listings/service";

/** PUT /api/listings/:id/i18n/:lang (lang = ko | zh-CN; legacy en → 404) { title, desc, tags[], reviewStatus?, source?, fields? (zh-CN) } */
export const PUT = authed<{ id: string; lang: string }>({ action: "listing:read" }, async ({ req, params, user, ip }) => {
  if (!isApiLang(params.lang)) throw notFound();
  return json(await putListingI18n(user, params.id, params.lang, await readJson(req), ip));
});
