import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { revealPayeeBank } from "@/server/settlement/payee-bank";

/**
 * POST /api/admin/settlement/payee-bank {accountKind, accountId} | {shopSupplierId} — ADMIN: '전체 번호 보기' on a pay
 * row. Full account number / supplier account memo; every read is written to pii_access_logs.
 */
export const POST = authed({ action: "settlement:manage" }, async ({ req, user, ip }) => json(await revealPayeeBank(getDb(), user, await readJson(req), ip)));
