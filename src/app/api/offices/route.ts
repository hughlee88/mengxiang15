import { authed, json, readJson } from "@/server/http";
import { createOffice, listOffices } from "@/server/offices";

/** GET /api/offices — ADMIN/INTERPRETER all, BROKER own */
export const GET = authed({ action: "office:read" }, async ({ user }) => json({ items: await listOffices(user) }));

/** POST /api/offices — ADMIN */
export const POST = authed({ action: "office:manage" }, async ({ req, user, ip }) => json(await createOffice(user, await readJson(req), ip), { status: 201 }));
