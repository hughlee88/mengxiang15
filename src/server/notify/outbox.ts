/**
 * Outbox viewer (ADMIN, /admin/outbox) — latest notifications with their rendered text, for the 시험 운영 (TRIAL_MODE=1,
 * EMAIL_DRIVER / KAKAO_DRIVER = dev: nothing really leaves the machine) and for checking what is waiting while the real
 * providers are not connected. Source: the notifications table (works across app / worker containers; the dev sender's
 * JSON files under <STORAGE_DIR>/outbox carry the same text).
 * The recipient address (staff email / phone) is personal data → every listed row is logged in pii_access_logs.
 * Template variables contain no customer PII (see notify/service.ts).
 */
import { z } from "zod";
import { forbidden } from "../errors";
import { getDb } from "../db";
import type { Actor } from "../rbac/ownership";
import { can } from "../rbac/permissions";
import { isTrialMode } from "../trial";
import { driverStates } from "./senders";
import { isTemplateCode, render } from "./templates";

export const outboxQuery = z.object({
  status: z.enum(["PENDING", "SENT", "FAILED", "SKIPPED"]).optional(),
  channel: z.enum(["EMAIL", "KAKAO"]).optional(),
  take: z.coerce.number().int().min(1).max(200).default(50),
  before: z.string().max(40).optional(),
});

export async function listOutbox(actor: Actor, raw: Record<string, string>, ip: string) {
  if (!can(actor.role, "outbox:read")) throw forbidden();
  const q = outboxQuery.parse(raw);
  const db = getDb();
  let cursorAt: Date | null = null;
  if (q.before) cursorAt = (await db.notification.findUnique({ where: { id: q.before }, select: { createdAt: true } }))?.createdAt ?? null;
  const rows = await db.notification.findMany({
    where: {
      ...(q.status ? { status: q.status } : {}),
      ...(q.channel ? { channel: q.channel } : {}),
      ...(cursorAt && q.before ? { OR: [{ createdAt: { lt: cursorAt } }, { createdAt: cursorAt, id: { lt: q.before } }] } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: q.take + 1,
  });
  const page = rows.slice(0, q.take);
  if (page.length)
    await db.piiAccessLog.createMany({
      data: page.map((n) => ({ actorId: actor.id, actorRole: actor.role, targetType: "notification", targetId: n.id, fields: ["address"], purpose: "admin.outbox.list", ip })),
    });
  const items = page.map((n) => {
    const vars = (n.payload ?? {}) as Record<string, unknown>;
    const r = isTemplateCode(n.template) ? render(n.template, vars) : null;
    return {
      id: n.id, channel: n.channel, template: n.template, status: n.status, address: n.address, attempts: n.attempts, provider: n.provider,
      providerMessageId: n.providerMessageId, error: n.error, relatedType: n.relatedType, relatedId: n.relatedId,
      createdAt: n.createdAt.toISOString(), sentAt: n.sentAt?.toISOString() ?? null,
      subject: r && n.channel === "EMAIL" ? r.emailSubject : null,
      text: r ? (n.channel === "EMAIL" ? r.emailText : r.kakaoText) : null,
    };
  });
  return { trialMode: isTrialMode(), drivers: driverStates(), items, nextBefore: rows.length > q.take ? page[page.length - 1]!.id : null };
}
