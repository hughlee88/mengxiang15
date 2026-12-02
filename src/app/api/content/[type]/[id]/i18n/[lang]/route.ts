import { authed, json, readJson } from "@/server/http";
import { langParam } from "@/server/listings/validate";
import { parseContentType, putContentI18n } from "@/server/content/service";

type P = { type: string; id: string; lang: string };

/**
 * PUT /api/content/:type/:id/i18n/:lang { title, desc?, tags?, extra?, reviewStatus?, source? }
 * ko (Korean original): owner / ADMIN (supplier edit of published content → pending). zh-CN / en: ADMIN / INTERPRETER;
 * reviewStatus "published" requires a translation of every Korean value → 422 TRANSLATION_INCOMPLETE {missing}.
 */
export const PUT = authed<P>({}, async ({ req, params, user, ip }) =>
  json(await putContentI18n(user, parseContentType(params.type), params.id, langParam.parse(params.lang), await readJson(req), ip)),
);
