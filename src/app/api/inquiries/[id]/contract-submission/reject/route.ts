import { authed, json, readJson } from "@/server/http";
import { getDb } from "@/server/db";
import { rejectContractSubmission } from "@/server/contracts/submissions";

/** POST /api/inquiries/:id/contract-submission/reject {reason} — ADMIN (reason required) */
export const POST = authed<{ id: string }>({ action: "contract:review" }, async ({ req, params, user, ip }) =>
  json(await rejectContractSubmission(getDb(), user, params.id, await readJson(req), ip)),
);
