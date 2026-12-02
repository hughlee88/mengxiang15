import { z } from "zod";
import { authed, json, readJson } from "@/server/http";
import { promoteRawAsset } from "@/server/raw/service";

const body = z
  .object({ category: z.string().max(20), defectLevel: z.string().max(20).optional(), noteZh: z.string().max(500).nullable().optional(), noteKo: z.string().max(500).nullable().optional(), noteEn: z.string().max(500).nullable().optional(), trimStart: z.number().min(0).max(21600).nullable().optional() })
  .strict();

/**
 * POST /api/raw/:assetId/promote {category, defectLevel?, noteZh?, noteKo?, noteEn?, trimStart?} — ADMIN: raw photo / video
 * → listing media. Photos are processed now (HEIC → JPEG, ≤ 2048 px, 480 px thumb); videos are queued for the worker
 * (720p H.264 + poster; clips over media.video.maxSeconds are trimmed from `trimStart` seconds, default 0).
 * Response adds processStatus ("ready" | "uploaded" = queued). Errors: 422 PHOTO_CONVERT_FAILED / 409 NOT_PROMOTABLE
 * (documents) / CATEGORY_FULL / WRONG_MEDIA_KIND / RAW_ALREADY_IN_USE / 410 RAW_FILE_MISSING.
 */
export const POST = authed<{ assetId: string }>({ action: "listing:raw:promote" }, async ({ req, params, user, ip }) =>
  json(await promoteRawAsset(user, params.assetId, body.parse(await readJson(req)), ip)),
);
