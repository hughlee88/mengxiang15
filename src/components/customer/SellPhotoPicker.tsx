"use client";

import { useEffect, useRef } from "react";
import type { InquiryStrings } from "./inquiry-keys";

/** one picked photo (state lives in the form so it can block / build the submission) */
export interface SellPhoto {
  key: string;
  /** local object URL for the preview (revoked on remove / unmount) */
  preview: string;
  status: "uploading" | "done" | "error";
  pct: number;
  token: string | null;
  error: string | null;
}

/** Shrink JPEG/PNG/WebP in the browser before upload (long side ≤ 2048, JPEG 0.85) so roaming customers
 *  don't send 10 MB originals. Canvas re-encoding also drops EXIF (GPS); the server strips metadata anyway.
 *  HEIC and anything the browser can't decode is sent as-is (the server converts it). */
const SHRINK_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const SHRINK_MAX = 2048;
const SHRINK_MIN_BYTES = 600 * 1024;
async function shrinkPhoto(file: File): Promise<Blob> {
  if (!SHRINK_TYPES.has(file.type) || file.size < SHRINK_MIN_BYTES || typeof createImageBitmap !== "function") return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    const k = Math.min(1, SHRINK_MAX / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * k));
    const h = Math.max(1, Math.round(bmp.height * k));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", 0.85));
    return blob && blob.size < file.size ? blob : file;
  } catch {
    return file;
  }
}

export interface SellPhotoLimits {
  maxPhotos: number;
  maxBytes: number;
}

const ACCEPT = "image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif";
const MIB = 1024 * 1024;
const fill = (tpl: string, v: Record<string, string | number>) => tpl.replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? String(v[k]) : m));
let seq = 0;

/** server error code of the upload endpoint → customer message */
function uploadError(s: InquiryStrings, code: string, mb: number): string {
  switch (code) {
    case "FILE_TOO_LARGE":
      return fill(s["inq.err.PHOTO_TOO_LARGE"], { mb });
    case "UNSUPPORTED_TYPE":
      return s["inq.err.PHOTO_TYPE"];
    case "PHOTO_UNREADABLE":
    case "EMPTY_FILE":
      return s["inq.err.PHOTO_UNREADABLE"];
    case "RATE_LIMITED":
    case "TOO_MANY_PENDING":
      return s["err.RATE_LIMITED"];
    case "NETWORK":
      return s["err.NETWORK"];
    default:
      return s["inq.err.PHOTO_UNAVAILABLE"];
  }
}

/**
 * 我要卖 photos: up to `limits.maxPhotos` pickers with preview, upload progress (XHR) and remove. Each photo is
 * uploaded right after it is picked (POST /api/public/inquiries/sell-photos); the returned token is sent with the
 * inquiry. Removing an uploaded photo also deletes it on the server (best effort; unused uploads expire anyway).
 */
export function SellPhotoPicker({
  s, limits, photos, setPhotos, invalid, legend,
}: {
  /** legend template with {n} (default sell.photos "商品照片…") */
  legend?: string;
  s: InquiryStrings;
  limits: SellPhotoLimits;
  photos: SellPhoto[];
  setPhotos: (f: (p: SellPhoto[]) => SellPhoto[]) => void;
  invalid?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const xhrs = useRef(new Map<string, XMLHttpRequest>());
  const previews = useRef(new Set<string>());
  const mb = Math.floor(limits.maxBytes / MIB);

  useEffect(() => {
    const x = xhrs.current;
    const p = previews.current;
    return () => {
      for (const r of x.values()) r.abort();
      for (const u of p) URL.revokeObjectURL(u);
    };
  }, []);

  const patch = (key: string, v: Partial<SellPhoto>) => setPhotos((ps) => ps.map((p) => (p.key === key ? { ...p, ...v } : p)));

  async function upload(key: string, original: File) {
    const file = await shrinkPhoto(original);
    if (file.size > limits.maxBytes) {
      patch(key, { status: "error", error: uploadError(s, "FILE_TOO_LARGE", mb) });
      return;
    }
    const fd = new FormData();
    fd.append("file", file, file === original ? original.name : original.name.replace(/\.[^.]+$/, "") + ".jpg");
    const xhr = new XMLHttpRequest();
    xhrs.current.set(key, xhr);
    xhr.open("POST", "/api/public/inquiries/sell-photos");
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) patch(key, { pct: Math.min(99, Math.round((e.loaded / e.total) * 100)) });
    };
    xhr.onload = () => {
      xhrs.current.delete(key);
      let j: { data?: { token: string }; error?: { code: string } } | null = null;
      try {
        j = JSON.parse(xhr.responseText);
      } catch {
        j = null;
      }
      if (xhr.status === 201 && j?.data?.token) patch(key, { status: "done", pct: 100, token: j.data.token });
      else patch(key, { status: "error", error: uploadError(s, j?.error?.code ?? (xhr.status === 429 ? "RATE_LIMITED" : "UNKNOWN"), mb) });
    };
    xhr.onerror = () => {
      xhrs.current.delete(key);
      patch(key, { status: "error", error: uploadError(s, "NETWORK", mb) });
    };
    xhr.send(fd);
  }

  function onPick(files: FileList | null) {
    if (!files?.length) return;
    const room = Math.max(0, limits.maxPhotos - photos.length);
    const picked = Array.from(files).slice(0, room);
    const added: { p: SellPhoto; file: File }[] = picked.map((file) => {
      const key = `sp${++seq}`;
      const preview = URL.createObjectURL(file);
      previews.current.add(preview);
      // checked again on the server (magic bytes / setting) — this only saves a pointless upload
      const tooBig = file.size > limits.maxBytes && !SHRINK_TYPES.has(file.type);
      return { file, p: { key, preview, status: tooBig ? "error" : "uploading", pct: 0, token: null, error: tooBig ? uploadError(s, "FILE_TOO_LARGE", mb) : null } };
    });
    setPhotos((ps) => [...ps, ...added.map((a) => a.p)]);
    for (const a of added) if (a.p.status === "uploading") void upload(a.p.key, a.file);
    if (input.current) input.current.value = "";
  }

  function remove(p: SellPhoto) {
    xhrs.current.get(p.key)?.abort();
    xhrs.current.delete(p.key);
    URL.revokeObjectURL(p.preview);
    previews.current.delete(p.preview);
    setPhotos((ps) => ps.filter((x) => x.key !== p.key));
    if (p.token)
      fetch("/api/public/inquiries/sell-photos", { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: p.token }), credentials: "same-origin" }).catch(() => {});
  }

  if (limits.maxPhotos <= 0) return null;
  return (
    <fieldset className="fs" aria-describedby="sell-ph-hint">
      <legend>{fill(legend ?? s["sell.photos"], { n: limits.maxPhotos })}</legend>
      <span id="sell-ph-hint" className="fine">{fill(s["sell.photosHint"], { mb })}</span>
      <div className="sellph">
        {photos.map((p, i) => (
          <div key={p.key} className={`sellph-i ${p.status}`}>
            {/* eslint-disable-next-line @next/next/no-img-element -- local object URL preview */}
            <img src={p.preview} alt={fill(s["sell.photoAlt"], { n: i + 1 })} onError={(e) => ((e.currentTarget.style.visibility = "hidden"))} />
            {p.status === "uploading" && (
              <span className="sellph-st" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={p.pct} aria-label={fill(s["sell.photoUploading"], { pct: p.pct })}>
                {fill(s["sell.photoUploading"], { pct: p.pct })}
              </span>
            )}
            {p.status === "error" && <span className="sellph-st bad" role="alert">{p.error ?? s["sell.photoFailed"]}</span>}
            <button type="button" className="sellph-x" aria-label={fill(s["sell.photoRemove"], { n: i + 1 })} onClick={() => remove(p)}>×</button>
          </div>
        ))}
        {photos.length < limits.maxPhotos && (
          <label className="sellph-add">
            <input ref={input} data-field="sellPhotos" aria-invalid={invalid} type="file" accept={ACCEPT} multiple onChange={(e) => onPick(e.target.files)} />
            <span aria-hidden="true">＋</span>
            <span>{s["sell.photoAdd"]}</span>
          </label>
        )}
      </div>
    </fieldset>
  );
}
