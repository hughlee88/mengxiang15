import { z } from "zod";
import { authed, json, readJson } from "@/server/http";
import { createArchiveBatch } from "@/server/raw/archive";

const body = z
  .object({
    all: z.boolean().optional(),
    listingIds: z.array(z.string().min(1).max(64)).max(500).optional(),
    from: z.string().max(10).nullable().optional(),
    to: z.string().max(10).nullable().optional(),
  })
  .strict();

/** POST /api/admin/archive/batches {all | listingIds, from?, to?} — fix the originals of one ZIP (ADMIN) → 201 { batch } */
export const POST = authed({ action: "archive:manage" }, async ({ req, user, ip }) => {
  const b = body.parse(await readJson(req));
  return json(await createArchiveBatch(user, b, ip), { status: 201 });
});
