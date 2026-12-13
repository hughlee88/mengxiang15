import { authed, badRequest, json } from "@/server/http";
import { deleteLifeNewsImage, lifeNewsImageObject, uploadLifeNewsImage } from "@/server/life-news";
import { streamStoredObject } from "@/server/stream-file";

type P = { id: string };

/** GET /api/admin/life-news/:id/image — the stored picture (also of hidden posts), ADMIN */
export const GET = authed<P>({ action: "life_news:manage" }, async ({ req, params }) => {
  const o = await lifeNewsImageObject(params.id, { publicOnly: false });
  if (o.builtin) return new Response(null, { status: 302, headers: { location: o.builtin, "cache-control": "private, no-store" } });
  return streamStoredObject(req, o.key, { "content-type": o.mime, "cache-control": "private, no-store" });
});

/** PUT /api/admin/life-news/:id/image — multipart/form-data `file` (JPG/PNG/WebP), adds or replaces the picture */
export const PUT = authed<P>({ action: "life_news:manage" }, async ({ req, params, user, ip }) => {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw badRequest("BAD_FORM", "multipart/form-data 요청이어야 합니다.");
  }
  return json(await uploadLifeNewsImage(user, params.id, form, ip));
});

/** DELETE /api/admin/life-news/:id/image */
export const DELETE = authed<P>({ action: "life_news:manage" }, async ({ params, user, ip }) => json(await deleteLifeNewsImage(user, params.id, ip)));
