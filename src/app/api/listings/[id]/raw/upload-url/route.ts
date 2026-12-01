import { z } from "zod";
import { authed, json, readJson } from "@/server/http";
import { getRawUploadUrl } from "@/server/raw/service";

const body = z
  .object({
    name: z.string().max(1000).optional(),
    size: z.number().int().positive(),
    contentType: z.string().max(200).optional(),
    purpose: z.enum(["listing", "contract"]).optional(),
    kind: z.enum(["video", "photo", "document"]).optional(),
  })
  .strict();

/**
 * POST /api/listings/:id/raw/upload-url {name, size, contentType?, purpose?, kind?}
 * → { mode:"proxy", method:"PUT", url, headers, kind, maxBytes, accepted }  (now)
 * → { mode:"direct", method:"PUT", url, headers, expiresAt, completeUrl }    (W5, NCP Object Storage presigned)
 */
export const POST = authed<{ id: string }>({ action: "listing:raw" }, async ({ req, params, user }) =>
  json(await getRawUploadUrl(user, params.id, body.parse(await readJson(req)))),
);
