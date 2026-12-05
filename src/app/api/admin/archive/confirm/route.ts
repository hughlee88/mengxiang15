import { z } from "zod";
import { authed, json, readJson } from "@/server/http";
import { confirmArchivePurge } from "@/server/raw/archive";

const body = z
  .object({
    batchId: z.string().min(1).max(64),
    /** batch code shown after the download */
    code: z.string().max(40),
    /** "PC에 저장된 것을 확인했습니다" */
    saved: z.boolean(),
  })
  .strict();

/** POST /api/admin/archive/confirm {batchId, code, saved:true} — originals → archived, files removed from storage (ADMIN) */
export const POST = authed({ action: "archive:manage" }, async ({ req, user, ip }) => json(await confirmArchivePurge(user, body.parse(await readJson(req)), ip)));
