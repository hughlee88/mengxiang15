import { getDb } from "@/server/db";
import { authed, json, notFound } from "@/server/http";
import { getFeeRuleVersionByNumber, serializeFeeRuleVersion } from "@/server/settlement/fee-rules";

/** GET /api/admin/fee-rules/:version — one version (full content). ADMIN */
export const GET = authed<{ version: string }>({ action: "feerules:read" }, async ({ params }) => {
  if (!/^\d{1,9}$/.test(params.version)) throw notFound();
  const v = await getFeeRuleVersionByNumber(getDb(), Number(params.version));
  if (!v) throw notFound();
  return json(serializeFeeRuleVersion(v));
});
