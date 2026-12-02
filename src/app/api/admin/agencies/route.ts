import { authed, json, readJson } from "@/server/http";
import { createAgency, listAgencies } from "@/server/agencies";

/** GET /api/admin/agencies — ADMIN list (contact masked) */
export const GET = authed({ action: "agency:manage" }, async ({ user }) => json(await listAgencies(user)));

/** POST /api/admin/agencies {name, contactName?, phone?, wechatId?, bankName?, bankAccount?, accountHolder?, bizRegNo?, active?} → 201 full view (PII read logged) */
export const POST = authed({ action: "agency:manage" }, async ({ req, user, ip }) => json(await createAgency(user, await readJson(req), ip), { status: 201 }));
