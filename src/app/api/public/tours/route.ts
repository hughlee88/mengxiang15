import { json, open } from "@/server/http";
import { listPublicContent } from "@/server/content/public";

/**
 * GET /api/public/tours?lang&take&cursor + filters: area
 * Approved content with customer text (requested lang → zh-CN; never unreviewed machine text) → { items: cards[], nextCursor }
 */
export const GET = open(async ({ req }) => json(await listPublicContent("TOUR", req.nextUrl.searchParams)));
