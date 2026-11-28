import { z } from "zod";
import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";

const q = z.object({
  targetType: z.string().max(40).optional(),
  targetId: z.string().max(60).optional(),
  actorId: z.string().max(40).optional(),
  take: z.coerce.number().int().min(1).max(200).default(50),
  before: z.coerce.bigint().optional(),
});

/** GET /api/admin/audit — ADMIN; newest first; paginate with ?before=<id> */
export const GET = authed({ action: "audit:read" }, async ({ req }) => {
  const p = q.parse(Object.fromEntries(req.nextUrl.searchParams));
  const rows = await getDb().auditLog.findMany({
    where: { targetType: p.targetType, targetId: p.targetId, actorId: p.actorId, ...(p.before ? { id: { lt: p.before } } : {}) },
    orderBy: { id: "desc" },
    take: p.take,
  });
  return json({
    items: rows.map((r) => ({ id: r.id.toString(), actorId: r.actorId, actorRole: r.actorRole, action: r.action, targetType: r.targetType, targetId: r.targetId, before: r.before, after: r.after, ip: r.ip, at: r.at.toISOString() })),
    nextBefore: rows.length === p.take ? rows[rows.length - 1]!.id.toString() : null,
  });
});
