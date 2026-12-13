import { authed, json } from "@/server/http";
import { opsTodo } from "@/server/ops/todo";

/**
 * GET /api/admin/todo — ADMIN: 오늘 할 일 counts (승인 대기, 미응답 문의, 계약 확인 대기, 광고료 미수, 여행사 수수료 미납,
 * 지급할 정산) + flags.stats. Counts and sums only, no customer data. See src/server/ops/todo.ts.
 */
export const GET = authed({ action: "settlement:manage" }, async ({ user }) => json(await opsTodo(user)));
