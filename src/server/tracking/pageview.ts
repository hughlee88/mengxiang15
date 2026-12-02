/**
 * Own page-view log (no third-party analytics; HANDOFF 2.10 / 5장 분석). The customer pages send a small beacon to
 * POST /api/track/pv; bots / prefetches are dropped. storeId = the visitor's most recent ACTIVE QR store, so visits can
 * be split per store.
 */
import { z } from "zod";
import { isApiLang, toDbLang } from "@/lib/lang";
import { getDb, type Db } from "../db";
import { isBotUserAgent } from "./bots";
import { isVisitorId } from "./scan";

export const pageViewSchema = z
  .object({
    path: z.string().min(1).max(500),
    lang: z.string().max(10).optional().nullable(),
    referrer: z.string().max(1000).optional().nullable(),
  })
  .strict();

/** path only (no query / hash), must be a site path, no API / static paths */
export function cleanPath(p: string): string | null {
  const v = p.trim().split(/[?#]/)[0]!;
  if (!v.startsWith("/") || v.startsWith("//") || v.startsWith("/api/") || v.startsWith("/_next/")) return null;
  return v.slice(0, 300);
}

/** same-site referrer → its path; external → host only; nothing else is stored */
export function cleanReferrer(r: string | null | undefined, ownHost: string | null): string | null {
  if (!r) return null;
  try {
    const u = new URL(r);
    if (ownHost && u.host === ownHost) return cleanPath(u.pathname);
    return u.host.slice(0, 200) || null;
  } catch {
    return null;
  }
}

export async function recordPageView(
  input: { body: unknown; visitorId: string | null | undefined; userId: string | null; ua: string | null; ownHost: string | null },
  db: Db = getDb(),
): Promise<{ recorded: boolean; reason?: string }> {
  if (isBotUserAgent(input.ua)) return { recorded: false, reason: "BOT" };
  const b = pageViewSchema.parse(input.body);
  const path = cleanPath(b.path);
  if (!path) return { recorded: false, reason: "BAD_PATH" };
  const visitorId = isVisitorId(input.visitorId) ? input.visitorId : null;
  let storeId: string | null = null;
  if (visitorId || input.userId) {
    const last = await db.scan.findFirst({
      where: { OR: [...(visitorId ? [{ visitorId }] : []), ...(input.userId ? [{ userId: input.userId }] : [])], store: { status: "ACTIVE" } },
      orderBy: { scannedAt: "desc" },
      select: { storeId: true },
    });
    storeId = last?.storeId ?? null;
  }
  await db.pageView.create({
    data: { visitorId, userId: input.userId, path, storeId, lang: isApiLang(b.lang) ? toDbLang(b.lang) : null, referrer: cleanReferrer(b.referrer, input.ownHost) },
  });
  return { recorded: true };
}
