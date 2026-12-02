import { authed, json, readJson } from "@/server/http";
import { deleteContent, getContent, parseContentType, updateContent } from "@/server/content/service";

type P = { type: string; id: string };

/** GET /api/content/:type/:id → StaffContent (404 when not visible to the caller) */
export const GET = authed<P>({ action: "content:read" }, async ({ params, user }) => json(await getContent(user, parseContentType(params.type), params.id)));

/**
 * PATCH /api/content/:type/:id — owner or ADMIN. ADMIN-only keys from a supplier → 403 {fields}. A supplier's edit of
 * approved / hidden content → status pending. → { item, warnings } (FEE_SPLIT_EXCEEDS_PRICE after a price change)
 */
export const PATCH = authed<P>({}, async ({ req, params, user, ip }) => json(await updateContent(user, parseContentType(params.type), params.id, await readJson(req), ip)));

/** DELETE /api/content/:type/:id — drafts only (409 DELETE_DRAFT_ONLY) */
export const DELETE = authed<P>({}, async ({ params, user, ip }) => json(await deleteContent(user, parseContentType(params.type), params.id, ip)));
