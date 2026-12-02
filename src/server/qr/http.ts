import type { QrPdfResult } from "./render";

export function pdfResponse(r: QrPdfResult, filename: string): Response {
  return new Response(r.bytes as BodyInit, {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="${filename.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
      "cache-control": "private, no-store",
      "x-qr-cjk-font": r.cjkFont ? "1" : "0",
    },
  });
}
