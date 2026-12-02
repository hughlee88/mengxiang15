/**
 * QR images for store cards. Server-side only (qrcode 1.5.4 → PNG via pngjs; pdf-lib 1.17.1 + @pdf-lib/fontkit 1.1.1
 * for the printable A6 card). The QR encodes `${APP_ORIGIN}/?s=<store code>` (HANDOFF 5장 QR).
 */
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import QRCode from "qrcode";
import { QR_CARD_COPY } from "@/lib/qr-copy";
import { QR } from "../config";
import { storeQrTarget } from "../stores/code";
import { loadCjkFont } from "./font";

export { storeQrTarget };

export function clampQrSize(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n)) return QR.PNG_DEFAULT_SIZE;
  return Math.min(Math.max(n, QR.PNG_MIN_SIZE), QR.PNG_MAX_SIZE);
}

/** PNG bytes of the QR code (error correction M, 2-module quiet zone). */
export async function qrPng(text: string, size: number = QR.PNG_DEFAULT_SIZE): Promise<Uint8Array> {
  const buf = await QRCode.toBuffer(text, { type: "png", width: clampQrSize(size), margin: 2, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } });
  return new Uint8Array(buf);
}

/** A6 portrait in PDF points (105 × 148 mm) */
const A6 = { w: 297.64, h: 419.53 };

export interface QrCardStore {
  code: string;
  /** Korean name */
  name: string;
  /** Chinese name — printed as the store name when set (customers read Chinese); the Korean name goes below, small */
  nameZh?: string | null;
}

/** Draws the QR as vector squares (sharp at any print size), horizontal runs merged. */
function drawQr(page: PDFPage, text: string, x: number, y: number, size: number) {
  const qr = QRCode.create(text, { errorCorrectionLevel: "M" });
  const n = qr.modules.size;
  const quiet = 2;
  const cell = size / (n + quiet * 2);
  page.drawRectangle({ x, y, width: size, height: size, color: rgb(1, 1, 1) });
  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (!qr.modules.get(r, c)) {
        c++;
        continue;
      }
      let e = c;
      while (e + 1 < n && qr.modules.get(r, e + 1)) e++;
      // PDF y axis points up: row 0 is at the top
      page.drawRectangle({ x: x + (quiet + c) * cell, y: y + size - (quiet + r + 1) * cell, width: (e - c + 1) * cell, height: cell, color: rgb(0, 0, 0) });
      c = e + 1;
    }
  }
}

const ascii = (s: string) => s.replace(/[^\x20-\x7e]/g, "").trim();

function centered(page: PDFPage, font: PDFFont, text: string, y: number, size: number, maxWidth: number, color = rgb(0, 0, 0)) {
  if (!text) return;
  let s = size;
  while (s > 6 && font.widthOfTextAtSize(text, s) > maxWidth) s -= 0.5;
  const w = font.widthOfTextAtSize(text, s);
  page.drawText(text, { x: (A6.w - w) / 2, y, size: s, font, color });
}

export interface QrPdfResult {
  bytes: Uint8Array;
  /** false → no CJK font on the server: Chinese / Korean text was left out (ASCII fallback) */
  cjkFont: boolean;
}

/** One A6 card per store: headline (zh), QR, store name, code, short Korean note, URL. */
export async function qrCardsPdf(stores: QrCardStore[]): Promise<QrPdfResult> {
  const doc = await PDFDocument.create();
  doc.setTitle(stores.length === 1 ? `QR ${stores[0]!.code}` : `QR cards (${stores.length})`);
  doc.setProducer("mengxiang15");
  doc.setCreator("mengxiang15");
  const cjk = await loadCjkFont();
  let font: PDFFont;
  if (cjk) {
    doc.registerFontkit(fontkit);
    font = await doc.embedFont(cjk.bytes, { subset: true });
  } else {
    font = await doc.embedFont(StandardFonts.Helvetica);
  }
  const t = (s: string) => (cjk ? s : ascii(s));
  const grey = rgb(0.35, 0.35, 0.35);
  const maxW = A6.w - 40;
  for (const s of stores) {
    const page = doc.addPage([A6.w, A6.h]);
    const url = storeQrTarget(s.code);
    if (cjk) {
      centered(page, font, QR_CARD_COPY.brand, A6.h - 36, 11, maxW, grey);
      centered(page, font, QR_CARD_COPY.headlineZh, A6.h - 66, 22, maxW);
      centered(page, font, QR_CARD_COPY.sublineZh, A6.h - 88, 11, maxW, grey);
    } else {
      centered(page, font, QR_CARD_COPY.fallbackHeadline, A6.h - 66, 15, maxW);
    }
    const qrSize = 196;
    drawQr(page, url, (A6.w - qrSize) / 2, A6.h - 100 - qrSize, qrSize);
    const zh = s.nameZh?.trim() ?? "";
    const name = t(zh || s.name);
    centered(page, font, cjk ? `${QR_CARD_COPY.storeLabelZh} · ${name}` : name || t(s.name), 96, 13, maxW);
    centered(page, font, s.code, 76, 12, maxW, grey);
    if (cjk && zh && zh !== s.name.trim()) centered(page, font, s.name, 61, 8, maxW, grey);
    if (cjk) centered(page, font, QR_CARD_COPY.noteKo, 42, 7, maxW, grey);
    centered(page, font, url, 28, 7, maxW, grey);
  }
  return { bytes: await doc.save(), cjkFont: !!cjk };
}
