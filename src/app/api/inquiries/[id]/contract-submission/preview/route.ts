import { getDb } from "@/server/db";
import { authed, json, readJson } from "@/server/http";
import { previewContractFee } from "@/server/contracts/submissions";

/** POST /api/inquiries/:id/contract-submission/preview (same body as the submission) — 중개보수 미리 계산, nothing saved. BROKER (own office), ADMIN */
export const POST = authed<{ id: string }>({ action: "contract:read" }, async ({ req, params, user }) => json(await previewContractFee(getDb(), user, params.id, await readJson(req))));
