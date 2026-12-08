import { z } from "zod";
import { LANGS, DEFAULT_LANG } from "@/lib/lang";
import { json, open } from "@/server/http";
import { listPublicListings } from "@/server/listings/service";

const q = z.object({
  sec: z.enum(["rent", "estate"]).default("rent"),
  area: z.enum(["nohyeong", "yeon", "gujeju", "other"]).optional(),
  ptype: z.enum(["apt", "house", "officetel", "shop", "land"]).optional(),
  lang: z.enum(LANGS).catch(DEFAULT_LANG).default(DEFAULT_LANG),
  take: z.coerce.number().int().min(1).max(50).optional(),
  cursor: z.string().max(40).optional(),
});

/** GET /api/public/listings — customer feed: approved + published text (lang → zh-CN fallback) */
export const GET = open(async ({ req }) => json(await listPublicListings(q.parse(Object.fromEntries(req.nextUrl.searchParams)))));
