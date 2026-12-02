import { z } from "zod";
import { authed, json } from "@/server/http";
import { searchProperties } from "@/server/properties/service";

const q = z.object({
  /** "P-00012" / "p12", or address / building name / unit text ("모드니 201") */
  q: z.string().max(100).optional(),
  take: z.coerce.number().int().min(1).max(50).optional(),
});

/** GET /api/properties?q= — 호실 search (BROKER, ADMIN). History counts only include listings visible to the caller. */
export const GET = authed({ action: "property:read" }, async ({ req, user }) => {
  const query = q.parse(Object.fromEntries(req.nextUrl.searchParams));
  return json(await searchProperties(user, query.q, query.take));
});
