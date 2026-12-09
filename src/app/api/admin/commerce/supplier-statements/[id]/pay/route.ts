import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { paySupplierStatement } from "@/server/commerce/settlement";

/** POST /api/admin/commerce/supplier-statements/:id/pay {paidAt, bankRef, memo?} — ADMIN: 상품 공급자 정산서 지급 완료 (final) */
export const POST = authed<{ id: string }>({ action: "supplier:manage" }, async ({ req, params, user, ip }) =>
  json(await paySupplierStatement(getDb(), user, params.id, await readJson(req), ip)),
);
