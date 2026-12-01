import { authed, badRequest, json } from "@/server/http";
import { getDb } from "@/server/db";
import { confirmContractSubmission } from "@/server/contracts/submissions";

/** POST /api/inquiries/:id/contract-submission/confirm {note?} — ADMIN: Contract + fee rule snapshot (now), inquiry contractedAt/paidAt */
export const POST = authed<{ id: string }>({ action: "contract:review" }, async ({ req, params, user, ip }) => {
  const text = await req.text();
  let body: unknown = {};
  if (text.trim()) {
    try {
      body = JSON.parse(text);
    } catch {
      throw badRequest("BAD_JSON", "JSON 형식이 올바르지 않습니다.");
    }
  }
  return json(await confirmContractSubmission(getDb(), user, params.id, body, ip));
});
