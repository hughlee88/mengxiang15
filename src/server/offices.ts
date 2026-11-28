import { z } from "zod";
import { writeAudit } from "./audit";
import { forbidden, notFound } from "./errors";
import { getDb, type BrokerOffice } from "./db";
import { canAccessOffice, type Actor } from "./rbac/ownership";
import { can } from "./rbac/permissions";

/** 중개사무소 법정 표시 5항목 */
export const officeSchema = z
  .object({
    name: z.string().trim().max(100),
    addr: z.string().trim().max(200),
    tel: z.string().trim().max(40),
    regNo: z.string().trim().max(60),
    brokerName: z.string().trim().max(40),
  })
  .strict();

export function officeView(o: BrokerOffice) {
  return { id: o.id, name: o.name, addr: o.addr, tel: o.tel, regNo: o.regNo, brokerName: o.brokerName, active: o.active, updatedAt: o.updatedAt.toISOString() };
}

export async function listOffices(actor: Actor) {
  const db = getDb();
  if (actor.role === "BROKER") {
    if (!actor.officeId) return [];
    const o = await db.brokerOffice.findUnique({ where: { id: actor.officeId } });
    return o ? [officeView(o)] : [];
  }
  return (await db.brokerOffice.findMany({ orderBy: { createdAt: "asc" } })).map(officeView);
}

export async function getOffice(actor: Actor, id: string) {
  if (!canAccessOffice(actor, id, "read")) throw notFound();
  const o = await getDb().brokerOffice.findUnique({ where: { id } });
  if (!o) throw notFound();
  return officeView(o);
}

export async function createOffice(actor: Actor, body: unknown, ip: string) {
  if (!can(actor.role, "office:manage")) throw forbidden();
  const input = officeSchema.partial().parse(body);
  const db = getDb();
  return db.$transaction(async (tx) => {
    const o = await tx.brokerOffice.create({ data: input });
    await writeAudit(tx, { actor, action: "office.create", targetType: "office", targetId: o.id, after: o, ip });
    return officeView(o);
  });
}

/** ADMIN: any office. BROKER: own office only. Changes apply to every listing's legal office display. */
export async function updateOffice(actor: Actor, id: string, body: unknown, ip: string) {
  const allowed = can(actor.role, "office:manage") || (can(actor.role, "office:update_own") && canAccessOffice(actor, id, "write"));
  if (!allowed) throw actor.role === "BROKER" ? notFound() : forbidden();
  const input = officeSchema.partial().parse(body);
  const db = getDb();
  const before = await db.brokerOffice.findUnique({ where: { id } });
  if (!before) throw notFound();
  return db.$transaction(async (tx) => {
    const o = await tx.brokerOffice.update({ where: { id }, data: input });
    await writeAudit(tx, { actor, action: "office.update", targetType: "office", targetId: id, before, after: o, ip });
    return officeView(o);
  });
}
