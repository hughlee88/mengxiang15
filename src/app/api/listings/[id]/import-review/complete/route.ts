import { authed, json, readJson } from "@/server/http";
import { completeImportReview } from "@/server/listings/import";

/** POST /api/listings/:id/import-review/complete {note?} — ADMIN completes the review of imported data → listing */
export const POST = authed<{ id: string }>({ action: "listing:import_review" }, async ({ req, params, user, ip }) =>
  json(await completeImportReview(user, params.id, (await readJson(req).catch(() => ({}))) ?? {}, ip)),
);
