import { open } from "@/server/http";
import { storePhotoObject } from "@/server/stores/service";
import { streamStoredObject } from "@/server/stream-file";

/** GET /api/public/stores/:id/photo — thumbnail for the customer store-choice list (ACTIVE stores only, else 404) */
export const GET = open<{ id: string }>(async ({ req, params }) => {
  const o = await storePhotoObject(params.id, { publicOnly: true, thumb: true });
  return streamStoredObject(req, o.key, { "content-type": o.mime, "cache-control": "public, max-age=86400" });
});
