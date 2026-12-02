import { z } from "zod";
import { authed, json, readJson } from "@/server/http";
import { promoteRawAsset } from "@/server/raw/service";

const body = z
  .object({ category: z.string().max(20), defectLevel: z.string().max(20).optional(), noteZh: z.string().max(500).nullable().optional(), noteKo: z.string().max(500).nullable().optional(), noteEn: z.string().max(500).nullable().optional() })
  .strict();

/**
 * POST /api/raw/:assetId/promote {category, defectLevel?, noteZh?, noteKo?, noteEn?} — ADMIN: copy a raw photo into listing media.
 * 409 VIDEO_NEEDS_PROCESSING (videos: W3) / PHOTO_NEEDS_PROCESSING (HEIC or > photo limit) / NOT_PROMOTABLE (documents)
 * / CATEGORY_FULL / RAW_ALREADY_IN_USE.
 */
export const POST = authed<{ assetId: string }>({ action: "listing:raw:promote" }, async ({ req, params, user, ip }) =>
  json(await promoteRawAsset(user, params.assetId, body.parse(await readJson(req)), ip)),
);
