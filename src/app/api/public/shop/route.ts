import { json, open } from "@/server/http";
import { listPublicContent } from "@/server/content/public";

/**
 * GET /api/public/shop?lang&take&cursor + filters: cat (luxury|living|special), cond (NEW|USED; ignored for special)
 * Approved content with customer text (requested lang → zh-CN; never unreviewed machine text) → { items: cards[], nextCursor }
 */
export const GET = open(async ({ req }) => json(await listPublicContent("SHOP_ITEM", req.nextUrl.searchParams)));
