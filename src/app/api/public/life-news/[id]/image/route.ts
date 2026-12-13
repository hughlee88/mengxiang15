import { open } from "@/server/http";
import { lifeNewsImageObject } from "@/server/life-news";
import { streamStoredObject } from "@/server/stream-file";

/** GET /api/public/life-news/:id/image — picture of a visible 济州生活 post (hidden / missing → 404). URLs carry ?v=;
 * cached 1 hour only, so a picture the operator hides leaves phones and proxies soon */
export const GET = open<{ id: string }>(async ({ req, params }) => {
  const o = await lifeNewsImageObject(params.id, { publicOnly: true });
  return streamStoredObject(req, o.key, { "content-type": o.mime, "cache-control": "public, max-age=3600" });
});
