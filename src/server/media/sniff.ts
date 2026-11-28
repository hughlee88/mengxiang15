/** Detect the real file type from magic bytes (the client-provided MIME type is not trusted). */
export type Sniffed = { mime: "image/jpeg" | "image/png" | "image/webp" | "video/mp4" | "video/quicktime" | "video/webm"; ext: string; kind: "photo" | "video" };

export function sniff(b: Uint8Array): Sniffed | null {
  const at = (i: number, ...bytes: number[]) => bytes.every((x, k) => b[i + k] === x);
  const ascii = (i: number, n: number) => String.fromCharCode(...b.slice(i, i + n));
  if (b.length < 12) return null;
  if (at(0, 0xff, 0xd8, 0xff)) return { mime: "image/jpeg", ext: "jpg", kind: "photo" };
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { mime: "image/png", ext: "png", kind: "photo" };
  if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") return { mime: "image/webp", ext: "webp", kind: "photo" };
  if (at(0, 0x1a, 0x45, 0xdf, 0xa3)) return { mime: "video/webm", ext: "webm", kind: "video" };
  if (ascii(4, 4) === "ftyp") {
    const brand = ascii(8, 4);
    if (brand === "qt  ") return { mime: "video/quicktime", ext: "mov", kind: "video" };
    // HEIC/HEIF/AVIF images are also ISO-BMFF — not accepted as video
    if (["heic", "heix", "hevc", "hevx", "mif1", "msf1", "avif", "avis"].includes(brand)) return null;
    return { mime: "video/mp4", ext: "mp4", kind: "video" };
  }
  return null;
}
