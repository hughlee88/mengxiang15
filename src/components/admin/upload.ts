/**
 * 자료 올리기 client helpers: POST …/raw/upload-url, then PUT the raw file body with XMLHttpRequest so the UI can
 * show per-file progress. Errors are ApiErr with Korean messages (server messages are Korean already).
 */
import { api, ApiErr } from "./api";

export type RawKind = "video" | "photo" | "document";
export type RawPurpose = "listing" | "contract";

export interface RawAsset {
  id: string;
  listingId: string;
  kind: RawKind;
  purpose: RawPurpose;
  originalName: string;
  mime: string;
  sizeBytes: number;
  sha256: string;
  uploadedBy: string;
  /** display name of the uploader (null when not resolved) */
  uploaderName: string | null;
  status: "uploaded" | "in_use" | "discarded" | "archived" | string;
  note: string;
  promotedMediaId: string | null;
  downloadUrl: string;
  createdAt: string;
  updatedAt: string;
}

export interface RawList {
  listingId: string;
  listingNo: string;
  items: RawAsset[];
  limits: Record<RawKind, number>;
}

export const RAW_KIND_KO: Record<string, string> = { video: "동영상", photo: "사진", document: "서류" };
export const RAW_STATUS_KO: Record<string, string> = { uploaded: "업로드됨 · 처리 대기", in_use: "매물에 사용 중", discarded: "삭제됨", archived: "원본은 운영자 PC로 보관됨" };

export function formatBytes(n: number): string {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)}KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)}MB`;
  return `${(n / 1024 ** 3).toFixed(2)}GB`;
}

/** Korean message for an upload failure, incl. the size limit for FILE_TOO_LARGE. */
export function uploadErrorKo(e: unknown): string {
  if (!(e instanceof ApiErr)) return (e as Error)?.message || "업로드에 실패했습니다.";
  const d = (e.details ?? {}) as { maxBytes?: number; kind?: string };
  switch (e.code) {
    case "FILE_TOO_LARGE":
      return d.maxBytes
        ? `파일이 너무 큽니다. ${d.kind ? RAW_KIND_KO[d.kind] + " " : ""}최대 ${formatBytes(d.maxBytes)}까지 올릴 수 있습니다.`
        : e.message;
    case "UNSUPPORTED_TYPE":
      return `지원하지 않는 파일 형식입니다. ${e.message.replace(/^지원하지 않는 파일 형식입니다\s*/, "")}`.trim();
    case "EMPTY_FILE":
      return "빈 파일입니다.";
    case "UPLOAD_INCOMPLETE":
    case "NETWORK":
      return "업로드가 중간에 끊겼습니다. 다시 시도하세요.";
    case "ABORTED":
      return "업로드를 취소했습니다.";
    default:
      return e.message;
  }
}

interface UploadTarget {
  mode: "proxy" | "direct";
  method: "PUT";
  url: string;
  headers: Record<string, string>;
  kind: RawKind;
  maxBytes: number;
}

/** Content-Type the browser reports, with a fallback from the extension (some phones send "" for HEIC/MOV). */
function contentTypeOf(file: File): string {
  if (file.type) return file.type;
  const ext = file.name.toLowerCase().split(".").pop() ?? "";
  const map: Record<string, string> = {
    mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", m4v: "video/mp4", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png",
    webp: "image/webp", heic: "image/heic", heif: "image/heif", pdf: "application/pdf",
  };
  return map[ext] ?? "application/octet-stream";
}

export interface UploadHandle {
  promise: Promise<{ asset: RawAsset; duplicate: boolean }>;
  abort: () => void;
}

/**
 * Uploads one file. `onProgress(loaded, total)` is called while the body is sent.
 * opts.purpose "contract" = 계약서 사본 (document only, private).
 */
export function uploadRawFile(
  listingId: string,
  file: File,
  onProgress: (loaded: number, total: number) => void,
  opts: { purpose?: RawPurpose; kind?: RawKind } = {},
): UploadHandle {
  let xhr: XMLHttpRequest | null = null;
  let aborted = false;
  const promise = (async () => {
    const ct = contentTypeOf(file);
    const target = await api<UploadTarget>(`/api/listings/${encodeURIComponent(listingId)}/raw/upload-url`, {
      method: "POST",
      json: { name: file.name, size: file.size, contentType: ct, ...(opts.purpose ? { purpose: opts.purpose } : {}), ...(opts.kind ? { kind: opts.kind } : {}) },
    });
    if (aborted) throw new ApiErr(0, "ABORTED", "업로드를 취소했습니다.");
    if (target.mode !== "proxy") throw new ApiErr(501, "DIRECT_UPLOAD_NOT_IMPLEMENTED", "직접 업로드는 아직 지원하지 않습니다.");
    return new Promise<{ asset: RawAsset; duplicate: boolean }>((resolve, reject) => {
      const x = new XMLHttpRequest();
      xhr = x;
      x.open(target.method, target.url);
      x.withCredentials = true;
      for (const [k, v] of Object.entries(target.headers)) x.setRequestHeader(k, v);
      x.upload.onprogress = (ev) => onProgress(ev.loaded, ev.lengthComputable ? ev.total : file.size);
      x.onerror = () => reject(new ApiErr(0, "NETWORK", "업로드가 중간에 끊겼습니다. 다시 시도하세요."));
      x.onabort = () => reject(new ApiErr(0, "ABORTED", "업로드를 취소했습니다."));
      x.onload = () => {
        let j: { data?: { asset: RawAsset; duplicate: boolean }; error?: { code?: string; message?: string; details?: unknown } } | null = null;
        try {
          j = JSON.parse(x.responseText);
        } catch {
          j = null;
        }
        if (x.status >= 200 && x.status < 300 && j?.data) {
          onProgress(file.size, file.size);
          resolve(j.data);
        } else {
          const e = j?.error;
          reject(new ApiErr(x.status, e?.code ?? "UNKNOWN", e?.message ?? `업로드에 실패했습니다 (${x.status}).`, e?.details));
        }
      };
      x.send(file);
    });
  })();
  return {
    promise,
    abort: () => {
      aborted = true;
      xhr?.abort();
    },
  };
}
