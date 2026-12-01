import { authed, json, readJson } from "@/server/http";
import { getDb } from "@/server/db";
import { getContractSubmission, patchContractSubmission, submitContract } from "@/server/contracts/submissions";

type P = { id: string };

/** GET /api/inquiries/:id/contract-submission — ADMIN / BROKER (own office listing) → { inquiryId, listingId, listingNo, submission | null } */
export const GET = authed<P>({ action: "contract:read" }, async ({ params, user }) => json(await getContractSubmission(getDb(), user, params.id)));

/**
 * POST — BROKER submits {dealKind, contractDate, deposit?, monthlyRent?, salePrice?, leaseStart?, leaseEnd?,
 * paymentCompletedAt?, documentRawAssetId?, note?}. 계약서 사본: PUT /api/listings/:listingId/raw?purpose=contract first.
 */
export const POST = authed<P>({ action: "contract:submit" }, async ({ req, params, user, ip }) =>
  json(await submitContract(getDb(), user, params.id, await readJson(req), ip), { status: 201 }),
);

/** PATCH — BROKER edits while SUBMITTED/REJECTED (REJECTED → re-submitted); ADMIN only {paymentCompletedAt, reason} after CONFIRMED */
export const PATCH = authed<P>({ action: "contract:read" }, async ({ req, params, user, ip }) =>
  json(await patchContractSubmission(getDb(), user, params.id, await readJson(req), ip)),
);
