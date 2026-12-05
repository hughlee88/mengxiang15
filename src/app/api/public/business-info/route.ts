import { isLocale, DEFAULT_LOCALE } from "@/i18n";
import { getDb } from "@/server/db";
import { json, open } from "@/server/http";
import { getPublicBusinessInfo } from "@/server/business-info";

/**
 * GET /api/public/business-info?lang=zh-CN|ko|en → the legally displayed operator fields only (company, representative,
 * 사업자등록번호, 통신판매업 신고번호, address, customer contact, privacy officer name + contact, hosting) or null when
 * not configured. Whitelist: src/lib/business-info.ts publicBusinessInfo.
 */
export const GET = open(async ({ req }) => {
  const lang = req.nextUrl.searchParams.get("lang");
  return json(await getPublicBusinessInfo(getDb(), isLocale(lang) ? lang : DEFAULT_LOCALE));
});
