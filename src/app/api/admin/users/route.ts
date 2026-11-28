import { z } from "zod";
import { authed, json, readJson } from "@/server/http";
import { createStaffUser, listUsers } from "@/server/users";

const q = z.object({
  role: z.enum(["ADMIN", "BROKER", "INTERPRETER", "STORE", "AGENCY", "ADVERTISER", "SELLER", "CUSTOMER"]).optional(),
  take: z.coerce.number().int().min(1).max(200).optional(),
  cursor: z.string().max(40).optional(),
});

/** GET /api/admin/users — ADMIN; every returned row is recorded in pii_access_logs */
export const GET = authed({ action: "user:manage" }, async ({ req, user, ip }) => json(await listUsers(user, q.parse(Object.fromEntries(req.nextUrl.searchParams)), ip)));

/** POST /api/admin/users — ADMIN creates a staff account */
export const POST = authed({ action: "user:manage" }, async ({ req, user, ip }) => json(await createStaffUser(user, await readJson(req), ip), { status: 201 }));
