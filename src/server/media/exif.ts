/**
 * JPEG EXIF orientation (tag 0x0112) without a dependency. Phone cameras store pixels sideways and set this tag;
 * browsers rotate the ORIGINAL file on display, but ffmpeg (≤ 7) ignores it and our re-encoded output carries no
 * EXIF — so the pipeline applies the rotation explicitly (and strips EXIF incl. GPS).
 */
export type Orientation = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

/** Returns the EXIF orientation of a JPEG (1 when absent/invalid). Reads only the APP segments before image data. */
export function jpegOrientation(b: Uint8Array): Orientation {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return 1;
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return 1;
    const marker = b[i + 1];
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      i += 2;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) return 1; // start of scan / end — no EXIF before image data
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2) return 1;
    const start = i + 4;
    if (marker === 0xe1 && start + 6 <= b.length && String.fromCharCode(...b.slice(start, start + 6)) === "Exif\0\0") {
      return tiffOrientation(b, start + 6, Math.min(i + 2 + len, b.length));
    }
    i += 2 + len;
  }
  return 1;
}

function tiffOrientation(b: Uint8Array, t: number, end: number): Orientation {
  if (t + 8 > end) return 1;
  const le = b[t] === 0x49 && b[t + 1] === 0x49;
  const be = b[t] === 0x4d && b[t + 1] === 0x4d;
  if (!le && !be) return 1;
  const u16 = (o: number) => (le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
  const u32 = (o: number) => (le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000 : b[o] * 0x1000000 + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]));
  const ifd = t + u32(t + 4);
  if (ifd + 2 > end) return 1;
  const n = u16(ifd);
  for (let k = 0; k < n; k++) {
    const e = ifd + 2 + k * 12;
    if (e + 12 > end) return 1;
    if (u16(e) === 0x0112) {
      const v = u16(e + 8);
      return v >= 1 && v <= 8 ? (v as Orientation) : 1;
    }
  }
  return 1;
}

/** ffmpeg filters that turn stored pixels into the displayed orientation (empty for 1). */
export function orientationFilters(o: Orientation): string[] {
  switch (o) {
    case 2: return ["hflip"];
    case 3: return ["hflip", "vflip"];
    case 4: return ["vflip"];
    case 5: return ["transpose=0"]; // transpose (90° CCW + vertical flip)
    case 6: return ["transpose=1"]; // 90° clockwise
    case 7: return ["transpose=3"]; // transverse (90° CW + vertical flip)
    case 8: return ["transpose=2"]; // 90° counter-clockwise
    default: return [];
  }
}

/** orientation swaps width/height */
export const orientationSwaps = (o: Orientation) => o >= 5;

/** Test helper / tooling: minimal JPEG APP1 EXIF segment carrying only the orientation tag (big-endian TIFF). */
export function exifOrientationSegment(o: Orientation): Uint8Array {
  const tiff = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, o, 0, 0, 0, 0, 0, 0, 0, 0];
  const payload = [..."Exif\0\0"].map((c) => c.charCodeAt(0)).concat(tiff);
  const len = payload.length + 2;
  return new Uint8Array([0xff, 0xe1, len >> 8, len & 0xff, ...payload]);
}

/**
 * Removes every metadata segment from a baseline/progressive JPEG: APP1–APP15 (EXIF incl. GPS, XMP, ICC, maker
 * notes, Photoshop IRB …) and COM comments. APP0 (JFIF) and all image segments are kept; the entropy-coded data
 * after SOS is copied unchanged. Returns null when the bytes are not a well-formed JPEG header (callers reject it).
 */
export function stripJpegMetadata(b: Uint8Array): Uint8Array | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xff) {
      i += 1; // fill byte
      continue;
    }
    if (marker === 0xd9) {
      parts.push(b.subarray(i, i + 2));
      i += 2;
      break;
    }
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2 || i + 2 + len > b.length) return null;
    const seg = b.subarray(i, i + 2 + len);
    if (marker === 0xda) {
      // start of scan: keep the rest of the file as-is
      parts.push(b.subarray(i));
      i = b.length;
      break;
    }
    if (!((marker >= 0xe1 && marker <= 0xef) || marker === 0xfe)) parts.push(seg);
    i += 2 + len;
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** markers of the metadata segments (APP1–APP15, COM) before the image data — empty when the JPEG carries none */
export function jpegMetadataMarkers(b: Uint8Array): number[] {
  const found: number[] = [];
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return found;
  let i = 2;
  while (i + 4 <= b.length && b[i] === 0xff) {
    const marker = b[i + 1];
    if (marker === 0xda || marker === 0xd9) break;
    const len = (b[i + 2] << 8) | b[i + 3];
    if ((marker >= 0xe1 && marker <= 0xef) || marker === 0xfe) found.push(marker);
    i += 2 + len;
  }
  return found;
}
