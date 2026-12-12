import { getDb } from "@/server/db";
import { authed, json } from "@/server/http";
import { takeDownListingAfterContract } from "@/server/contracts/submissions";

/**
 * POST /api/inquiries/:id/contract-submission/take-down — 매물 공개 중단 (계약 완료): BROKER of the listing's office or ADMIN.
 * Listing → 작성 중 (normal "withdraw" transition, audited). Whoever is first takes it down; later calls → alreadyDown.
 */
export const POST = authed<{ id: string }>({ action: "contract:read" }, async ({ params, user, ip }) => json(await takeDownListingAfterContract(getDb(), user, params.id, ip)));
