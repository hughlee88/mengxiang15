import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { adminOrderView } from "@/server/commerce/orders";

/** GET /api/admin/orders/:id — ADMIN: order + splits (ORIGINAL / ADJUSTMENT) + refunds */
export const GET = authed<{ id: string }>({ action: "orders:manage" }, async ({ params }) => json(await adminOrderView(getDb(), params.id)));
