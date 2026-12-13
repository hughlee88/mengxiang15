/**
 * 주문 만들기 (ADMIN, orders:manage): find the customer account by WeChat ID or name instead of typing an internal id.
 * GET /api/admin/customers/lookup?q= — CUSTOMER accounts only, at most 10, PII → every returned row is logged in
 * pii_access_logs (purpose admin.orders.customer_lookup). The query itself is not stored.
 */
import { z } from "zod";
import { forbidden } from "../errors";
import type { Db } from "../db";
import type { Actor } from "../rbac/ownership";
import { can } from "../rbac/permissions";
import { normalizeWechatId } from "../auth/service";

const lookupQuery = z.object({ q: z.string().trim().min(2, "위챗 ID 또는 이름을 2자 이상 입력하세요.").max(60) });

export async function lookupCustomers(db: Db, actor: Actor, raw: unknown, ip?: string | null) {
  if (!can(actor.role, "orders:manage")) throw forbidden();
  const { q } = lookupQuery.parse(raw);
  const w = normalizeWechatId(q);
  const rows = await db.user.findMany({
    where: {
      role: "CUSTOMER",
      OR: [
        { wechatId: w },
        { wechatId: { contains: w, mode: "insensitive" } },
        { name: { contains: q, mode: "insensitive" } },
        { nickname: { contains: q, mode: "insensitive" } },
      ],
    },
    select: { id: true, wechatId: true, name: true, nickname: true, status: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 10,
  });
  // exact WeChat ID first
  rows.sort((a, b) => Number(b.wechatId === w) - Number(a.wechatId === w));
  if (rows.length)
    await db.piiAccessLog.createMany({
      data: rows.map((u) => ({ actorId: actor.id, actorRole: actor.role, targetType: "user", targetId: u.id, fields: ["wechatId", "name", "nickname"], purpose: "admin.orders.customer_lookup", ip: ip ?? null })),
    });
  return { items: rows.map((u) => ({ id: u.id, wechatId: u.wechatId, name: u.name, nickname: u.nickname, active: u.status === "ACTIVE" })) };
}
