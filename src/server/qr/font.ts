/**
 * CJK font for the QR card PDF. pdf-lib embeds only the glyphs used (subset), so the PDF stays small even though the
 * system font file is large. The font is NOT shipped in the repository: the server image installs a system font
 * (Debian: `fonts-wqy-microhei` or `fonts-wqy-zenhei`; both are TrueType (glyf) fonts that cover Simplified Chinese AND
 * Hangul and subset reliably). Override with PDF_CJK_FONT_PATH (+ PDF_CJK_FONT_INDEX for .ttc collections).
 * Without any font the PDF falls back to ASCII text (store code + URL) — see qr/render.ts.
 */
import { readFile } from "node:fs/promises";

export const CJK_FONT_CANDIDATES = [
  "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
  "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
  "/usr/share/fonts/wqy-microhei/wqy-microhei.ttc", // Alpine font-wqy-microhei
  "/usr/share/fonts/wqy-zenhei/wqy-zenhei.ttc",
];

/** Extracts face `index` of a TrueType Collection (.ttc) into a standalone sfnt (.ttf) buffer. Non-TTC input is returned as is. */
export function extractTtcFace(buf: Uint8Array, index = 0): Uint8Array {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const tag = String.fromCharCode(buf[0]!, buf[1]!, buf[2]!, buf[3]!);
  if (tag !== "ttcf") return buf;
  const numFonts = dv.getUint32(8);
  if (index < 0 || index >= numFonts) throw new Error(`TTC face ${index} out of range (0..${numFonts - 1})`);
  const off = dv.getUint32(12 + 4 * index);
  const numTables = dv.getUint16(off + 4);
  const tables: { tag: number; checksum: number; offset: number; length: number }[] = [];
  for (let i = 0; i < numTables; i++) {
    const r = off + 12 + 16 * i;
    tables.push({ tag: dv.getUint32(r), checksum: dv.getUint32(r + 4), offset: dv.getUint32(r + 8), length: dv.getUint32(r + 12) });
  }
  const headerLen = 12 + 16 * numTables;
  let total = headerLen;
  for (const t of tables) total += (t.length + 3) & ~3;
  const out = new Uint8Array(total);
  const odv = new DataView(out.buffer);
  out.set(buf.subarray(off, off + 12), 0); // sfnt version + numTables + search params
  let pos = headerLen;
  tables.forEach((t, i) => {
    const r = 12 + 16 * i;
    odv.setUint32(r, t.tag);
    odv.setUint32(r + 4, t.checksum);
    odv.setUint32(r + 8, pos);
    odv.setUint32(r + 12, t.length);
    out.set(buf.subarray(t.offset, t.offset + t.length), pos);
    pos += (t.length + 3) & ~3;
  });
  return out;
}

let cached: { path: string; bytes: Uint8Array } | null | undefined;

/** The CJK font bytes (cached per process), or null when none is installed. */
export async function loadCjkFont(): Promise<{ path: string; bytes: Uint8Array } | null> {
  if (cached !== undefined) return cached;
  const custom = process.env.PDF_CJK_FONT_PATH;
  const index = Number(process.env.PDF_CJK_FONT_INDEX ?? 0) || 0;
  for (const p of custom ? [custom] : CJK_FONT_CANDIDATES) {
    try {
      const raw = new Uint8Array(await readFile(/*turbopackIgnore: true*/ p));
      cached = { path: p, bytes: extractTtcFace(raw, index) };
      return cached;
    } catch {
      // try next
    }
  }
  console.warn("[qr] no CJK font found — QR card PDF falls back to ASCII text. Install fonts-wqy-microhei or set PDF_CJK_FONT_PATH.");
  cached = null;
  return null;
}

/** tests */
export function _resetFontCache() {
  cached = undefined;
}
