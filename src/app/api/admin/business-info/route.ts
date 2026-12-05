import { z } from "zod";
import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { getBusinessInfoAdmin, putBusinessInfo } from "@/server/business-info";

/** GET /api/admin/business-info — 사업자 정보 (full stored object + version metadata). ADMIN only. */
export const GET = authed({ action: "settings:read" }, async () => json(await getBusinessInfoAdmin(getDb())));

const body = z.object({ value: z.unknown(), reason: z.string().trim().min(1, "변경 사유를 입력하세요").max(300) }).strict();

/** PUT /api/admin/business-info { value, reason } — complete, validated object → new `business.info` settings version + audit. ADMIN only. */
export const PUT = authed({ action: "settings:write" }, async ({ req, user, ip }) => {
  const b = body.parse(await readJson(req));
  return json(await putBusinessInfo(getDb(), b.value, user, { reason: b.reason, ip }));
});
