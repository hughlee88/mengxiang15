import type { Role } from "./db";
import { Prisma } from "./db";

type DbLike = { auditLog: { create: (args: { data: Prisma.AuditLogUncheckedCreateInput }) => Promise<unknown> }; piiAccessLog: { create: (args: { data: Prisma.PiiAccessLogUncheckedCreateInput }) => Promise<unknown> } };

/** Convert BigInt/Decimal/Date to JSON-safe values for audit before/after snapshots. */
export function toJsonSafe(v: unknown): Prisma.InputJsonValue | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "bigint") return v.toString();
  if (v instanceof Date) return v.toISOString();
  if (Prisma.Decimal.isDecimal(v)) return (v as Prisma.Decimal).toString();
  if (Array.isArray(v)) return v.map((x) => toJsonSafe(x)) as Prisma.InputJsonValue;
  if (typeof v === "object") {
    const o: Record<string, Prisma.InputJsonValue | null> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (x !== undefined) o[k] = toJsonSafe(x);
    return o as Prisma.InputJsonValue;
  }
  return v as Prisma.InputJsonValue;
}

export interface AuditInput {
  actor: { id: string; role: Role } | null;
  action: string;
  targetType: string;
  targetId: string;
  before?: unknown;
  after?: unknown;
  ip?: string | null;
}

export async function writeAudit(db: DbLike, a: AuditInput) {
  await db.auditLog.create({
    data: {
      actorId: a.actor?.id ?? null,
      actorRole: a.actor?.role ?? null,
      action: a.action,
      targetType: a.targetType,
      targetId: a.targetId,
      before: a.before === undefined ? Prisma.DbNull : (toJsonSafe(a.before) ?? Prisma.DbNull),
      after: a.after === undefined ? Prisma.DbNull : (toJsonSafe(a.after) ?? Prisma.DbNull),
      ip: a.ip ?? null,
    },
  });
}

/** Log every staff read of personal data (wechatId, phone, name). */
export async function logPiiAccess(
  db: DbLike,
  p: { actor: { id: string; role: Role }; targetType: string; targetId: string; fields: string[]; purpose?: string; ip?: string | null },
) {
  await db.piiAccessLog.create({
    data: { actorId: p.actor.id, actorRole: p.actor.role, targetType: p.targetType, targetId: p.targetId, fields: p.fields, purpose: p.purpose ?? null, ip: p.ip ?? null },
  });
}
