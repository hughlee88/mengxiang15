import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { parseTemplateCategory, putTemplate, templateOverview } from "@/server/settlement/product-fee-splits";

type P = { category: string };

/** GET /api/admin/fee-templates/:category (SHOP|TRAVEL|AD) — { category, current, versions[] }. ADMIN */
export const GET = authed<P>({ action: "feerules:read" }, async ({ params }) => json(await templateOverview(getDb(), parseTemplateCategory(params.category))));

/** PUT /api/admin/fee-templates/:category { rows[], reason, effectiveFrom? } — new template version. ADMIN, audited */
export const PUT = authed<P>({ action: "feerules:write" }, async ({ req, params, user, ip }) =>
  json(await putTemplate(getDb(), parseTemplateCategory(params.category), await readJson(req), user, ip), { status: 201 }),
);
