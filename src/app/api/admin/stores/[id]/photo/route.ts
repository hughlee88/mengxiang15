import { authed, badRequest, json } from "@/server/http";
import { deleteStorePhoto, storePhotoObject, uploadStorePhoto } from "@/server/stores/service";
import { streamStoredObject } from "@/server/stream-file";

type P = { id: string };

/** GET /api/admin/stores/:id/photo[?v=thumb] — ADMIN */
export const GET = authed<P>({ action: "store:manage" }, async ({ req, params }) => {
  const o = await storePhotoObject(params.id, { publicOnly: false, thumb: req.nextUrl.searchParams.get("v") === "thumb" });
  return streamStoredObject(req, o.key, { "content-type": o.mime, "cache-control": "private, no-store" });
});

/** PUT /api/admin/stores/:id/photo — multipart/form-data `file` (JPG/PNG/WebP) → store detail */
export const PUT = authed<P>({ action: "store:manage" }, async ({ req, params, user, ip }) => {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw badRequest("BAD_FORM", "multipart/form-data 요청이어야 합니다.");
  }
  return json(await uploadStorePhoto(user, params.id, form, ip));
});

/** DELETE /api/admin/stores/:id/photo → store detail */
export const DELETE = authed<P>({ action: "store:manage" }, async ({ params, user, ip }) => json(await deleteStorePhoto(user, params.id, ip)));
