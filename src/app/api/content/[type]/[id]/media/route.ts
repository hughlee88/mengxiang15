import { ApiError, authed, json } from "@/server/http";
import { UPLOAD } from "@/server/config";
import { assertContentMediaWritable, uploadContentMedia } from "@/server/content/media";
import { getContent, parseContentType } from "@/server/content/service";

type P = { type: string; id: string };

/**
 * POST /api/content/:type/:id/media — multipart/form-data: file, category (photo | video | mapWide [tours]),
 * [durationSec], [allowTrim=1]. Owner or ADMIN. 201 { mediaId, flag, item }.
 */
export const POST = authed<P>({}, async ({ req, params, user, ip }) => {
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > UPLOAD.VIDEO_MAX_BYTES + 1024 * 1024) throw new ApiError(413, "FILE_TOO_LARGE", "파일이 너무 큽니다.");
  if (!(req.headers.get("content-type") ?? "").startsWith("multipart/form-data")) throw new ApiError(400, "BAD_CONTENT_TYPE", "multipart/form-data 요청이어야 합니다.");
  const type = parseContentType(params.type);
  await assertContentMediaWritable(user, type, params.id);
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw new ApiError(400, "BAD_FORM", "업로드 데이터를 읽을 수 없습니다.");
  }
  const r = await uploadContentMedia(user, type, params.id, form, ip);
  return json({ ...r, item: await getContent(user, type, params.id) }, { status: 201 });
});
