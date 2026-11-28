import { ApiError, authed, json } from "@/server/http";
import { UPLOAD } from "@/server/config";
import { uploadListingMedia } from "@/server/media/service";

/** POST /api/listings/:id/media — multipart/form-data: file, category, [defectLevel], [noteZh], [durationSec], [allowTrim=1] */
export const POST = authed<{ id: string }>({ action: "listing:media" }, async ({ req, params, user, ip }) => {
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > UPLOAD.VIDEO_MAX_BYTES + 1024 * 1024) throw new ApiError(413, "FILE_TOO_LARGE", "파일이 너무 큽니다.");
  if (!(req.headers.get("content-type") ?? "").startsWith("multipart/form-data")) throw new ApiError(400, "BAD_CONTENT_TYPE", "multipart/form-data 요청이어야 합니다.");
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw new ApiError(400, "BAD_FORM", "업로드 데이터를 읽을 수 없습니다.");
  }
  const r = await uploadListingMedia(user, params.id, form, ip);
  return json({ mediaId: r.media.id, flag: r.media.flag, listing: r.listing }, { status: 201 });
});
