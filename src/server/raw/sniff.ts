/**
 * Magic-byte detection for ORIGINAL uploads (자료 올리기). Wider than media/sniff.ts: HEIC/HEIF photos and PDF
 * documents are accepted here because these are originals for staff, never served publicly as-is.
 */
export type RawKind = "video" | "photo" | "document";

export type RawSniffed = {
  mime: "image/jpeg" | "image/png" | "image/webp" | "image/heic" | "image/heif" | "video/mp4" | "video/quicktime" | "video/webm" | "application/pdf";
  ext: string;
};

/** bytes needed to identify every accepted format */
export const RAW_SNIFF_BYTES = 64;

/** Formats accepted per raw kind (technical file formats, not business values). */
export const RAW_ALLOWED: Record<RawKind, readonly RawSniffed["mime"][]> = {
  video: ["video/mp4", "video/quicktime", "video/webm"],
  photo: ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"],
  document: ["application/pdf", "image/jpeg", "image/png"],
};

const HEIC_BRANDS = ["heic", "heix", "heim", "heis", "hevc", "hevx"];
const HEIF_BRANDS = ["mif1", "msf1"];
const AVIF_BRANDS = ["avif", "avis"];
/** classic QuickTime files may start with one of these atoms instead of ftyp */
const QT_ATOMS = ["moov", "mdat", "wide", "free", "skip", "pnot"];

export function sniffRaw(b: Uint8Array): RawSniffed | null {
  const at = (i: number, ...bytes: number[]) => bytes.every((x, k) => b[i + k] === x);
  const ascii = (i: number, n: number) => String.fromCharCode(...b.slice(i, i + n));
  if (b.length < 12) return null;
  if (at(0, 0x25, 0x50, 0x44, 0x46, 0x2d)) return { mime: "application/pdf", ext: "pdf" }; // %PDF-
  if (at(0, 0xff, 0xd8, 0xff)) return { mime: "image/jpeg", ext: "jpg" };
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { mime: "image/png", ext: "png" };
  if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") return { mime: "image/webp", ext: "webp" };
  if (at(0, 0x1a, 0x45, 0xdf, 0xa3)) return { mime: "video/webm", ext: "webm" };
  if (ascii(4, 4) === "ftyp") {
    const brand = ascii(8, 4);
    if (HEIC_BRANDS.includes(brand)) return { mime: "image/heic", ext: "heic" };
    if (HEIF_BRANDS.includes(brand)) return { mime: "image/heif", ext: "heif" };
    if (AVIF_BRANDS.includes(brand)) return null;
    if (brand === "qt  ") return { mime: "video/quicktime", ext: "mov" };
    return { mime: "video/mp4", ext: "mp4" };
  }
  if (QT_ATOMS.includes(ascii(4, 4))) return { mime: "video/quicktime", ext: "mov" };
  return null;
}

/**
 * Which raw kind a detected file becomes. Images are photos unless the uploader marks them as a document
 * (`hint = "document"`, e.g. a phone photo of the 법정 표시 paper) or the purpose is a contract copy.
 * Returns null when the format is not allowed for that kind.
 */
export function resolveRawKind(s: RawSniffed, opts: { purpose: "listing" | "contract"; hint?: RawKind | null }): RawKind | null {
  const wanted: RawKind | null =
    opts.purpose === "contract" ? "document" : opts.hint === "document" ? "document" : s.mime === "application/pdf" ? "document" : s.mime.startsWith("video/") ? "video" : "photo";
  return RAW_ALLOWED[wanted].includes(s.mime) ? wanted : null;
}

/** Display-safe original file name: no path, no control characters, ≤ 255 chars. */
export function cleanOriginalName(raw: string | null | undefined, fallbackExt: string): string {
  let n = (raw ?? "").normalize("NFC");
  n = n.split(/[\\/]/).pop() ?? "";
  n = n.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (n.length > 255) {
    const dot = n.lastIndexOf(".");
    const ext = dot > 0 && n.length - dot <= 10 ? n.slice(dot) : "";
    n = n.slice(0, 255 - ext.length) + ext;
  }
  return n && n !== "." && n !== ".." ? n : `upload.${fallbackExt}`;
}

/** RFC 6266 Content-Disposition with an ASCII fallback + UTF-8 filename*. */
export function contentDisposition(name: string, inline = false): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "download";
  return `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}
