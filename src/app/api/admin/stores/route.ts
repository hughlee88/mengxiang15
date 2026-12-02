import { z } from "zod";
import { authed, json, readJson } from "@/server/http";
import { createStore, listStores, STORE_STATUSES } from "@/server/stores/service";

const q = z.object({
  q: z.string().max(80).optional(),
  status: z.enum(STORE_STATUSES).optional(),
  take: z.coerce.number().int().min(1).max(200).optional(),
  cursor: z.string().max(40).optional(),
});

/** GET /api/admin/stores?q&status&take&cursor — ADMIN; PII masked (no access log) */
export const GET = authed({ action: "store:manage" }, async ({ req, user }) => json(await listStores(user, q.parse(Object.fromEntries(req.nextUrl.searchParams)))));

/** POST /api/admin/stores — ADMIN; code (S0001…) is issued by the server */
export const POST = authed({ action: "store:manage" }, async ({ req, user, ip }) => json(await createStore(user, await readJson(req), ip), { status: 201 }));
