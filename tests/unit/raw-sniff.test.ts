import { describe, expect, it } from "vitest";
import { cleanOriginalName, contentDisposition, resolveRawKind, sniffRaw } from "@/server/raw/sniff";

const pad = (head: number[] | string, n = 64) => {
  const b = new Uint8Array(n);
  const src = typeof head === "string" ? [...head].map((c) => c.charCodeAt(0)) : head;
  b.set(src);
  return b;
};
const ftyp = (brand: string) => pad([0, 0, 0, 0x18, ...[..."ftyp"].map((c) => c.charCodeAt(0)), ...[...brand].map((c) => c.charCodeAt(0))]);

describe("raw upload magic bytes", () => {
  it("detects originals: video mp4/mov/webm, photo jpg/png/webp/heic, document pdf", () => {
    expect(sniffRaw(ftyp("isom"))?.mime).toBe("video/mp4");
    expect(sniffRaw(ftyp("qt  "))?.mime).toBe("video/quicktime");
    expect(sniffRaw(pad([0, 0, 0, 8, ...[..."wide"].map((c) => c.charCodeAt(0))]))?.mime).toBe("video/quicktime");
    expect(sniffRaw(pad([0x1a, 0x45, 0xdf, 0xa3]))?.mime).toBe("video/webm");
    expect(sniffRaw(pad([0xff, 0xd8, 0xff, 0xe0]))?.mime).toBe("image/jpeg");
    expect(sniffRaw(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))?.mime).toBe("image/png");
    expect(sniffRaw(pad("RIFF\0\0\0\0WEBP"))?.mime).toBe("image/webp");
    expect(sniffRaw(ftyp("heic"))?.mime).toBe("image/heic");
    expect(sniffRaw(ftyp("mif1"))?.mime).toBe("image/heif");
    expect(sniffRaw(pad("%PDF-1.7"))?.mime).toBe("application/pdf");
  });
  it("rejects everything else (HTML, zip/docx, exe, avif, too short)", () => {
    expect(sniffRaw(pad("<!doctype html><script>"))).toBeNull();
    expect(sniffRaw(pad([0x50, 0x4b, 0x03, 0x04]))).toBeNull();
    expect(sniffRaw(pad("MZ\x90\0"))).toBeNull();
    expect(sniffRaw(ftyp("avif"))).toBeNull();
    expect(sniffRaw(new Uint8Array([0xff, 0xd8, 0xff]))).toBeNull();
  });
  it("kind: images are photos unless marked document; contracts accept pdf/jpg/png only", () => {
    const jpg = sniffRaw(pad([0xff, 0xd8, 0xff]))!;
    const heic = sniffRaw(ftyp("heic"))!;
    const pdf = sniffRaw(pad("%PDF-1.4"))!;
    const mp4 = sniffRaw(ftyp("mp42"))!;
    expect(resolveRawKind(jpg, { purpose: "listing" })).toBe("photo");
    expect(resolveRawKind(jpg, { purpose: "listing", hint: "document" })).toBe("document");
    expect(resolveRawKind(heic, { purpose: "listing", hint: "document" })).toBeNull();
    expect(resolveRawKind(pdf, { purpose: "listing" })).toBe("document");
    expect(resolveRawKind(mp4, { purpose: "listing" })).toBe("video");
    expect(resolveRawKind(mp4, { purpose: "contract" })).toBeNull();
    expect(resolveRawKind(jpg, { purpose: "contract" })).toBe("document");
    expect(resolveRawKind(pdf, { purpose: "contract" })).toBe("document");
  });
  it("original file name is display-only: no path, no control chars, ≤ 255", () => {
    expect(cleanOriginalName("../../etc/passwd", "jpg")).toBe("passwd");
    expect(cleanOriginalName("C:\\Users\\a\\방 사진.JPG", "jpg")).toBe("방 사진.JPG");
    expect(cleanOriginalName("a\u0000b\nc.mp4", "mp4")).toBe("abc.mp4");
    expect(cleanOriginalName("", "pdf")).toBe("upload.pdf");
    expect(cleanOriginalName("..", "pdf")).toBe("upload.pdf");
    const long = cleanOriginalName("x".repeat(400) + ".mov", "mov");
    expect(long).toHaveLength(255);
    expect(long.endsWith(".mov")).toBe(true);
  });
  it("Content-Disposition has an ASCII fallback and UTF-8 filename*", () => {
    expect(contentDisposition('계약서 "사본".pdf')).toBe(`attachment; filename="___ ____.pdf"; filename*=UTF-8''${encodeURIComponent('계약서 "사본".pdf')}`);
    expect(contentDisposition("a.pdf", true).startsWith("inline;")).toBe(true);
  });
});
