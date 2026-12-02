/**
 * 我要卖 photos (2026-12-02) — pure parts: accepted types by magic bytes, upload length pre-check, metadata stripping,
 * settings, ADMIN-only permission, and (with ffmpeg) the processing recipe: JPEG output ≤ 2048 px with no EXIF/GPS.
 */
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SELL_PHOTO } from "@/server/config";
import { ApiError } from "@/server/errors";
import { exifOrientationSegment, jpegMetadataMarkers, stripJpegMetadata } from "@/server/media/exif";
import { probeFile } from "@/server/media/probe";
import { processPhotoFile } from "@/server/media/transcode";
import { checkSellUploadLength, hashSellToken, isSellToken, sniffSellPhoto } from "@/server/inquiries/sell-photos";
import { can, ROLE_PERMISSIONS } from "@/server/rbac/permissions";
import { parseSettingValue, SETTING_KEYS } from "@/server/settings";
import { localizedName } from "@/lib/localized-name";

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const pad = (head: number[], n = 64) => new Uint8Array([...head, ...new Array(Math.max(0, n - head.length)).fill(0)]);
const ftyp = (brand: string) => pad([0, 0, 0, 0x18, ...ascii("ftyp"), ...ascii(brand)]);

/** APP1 segment carrying an EXIF-like payload with a "GPS" marker string (stands in for location metadata) */
function gpsApp1(): Uint8Array {
  const payload = [...ascii("Exif\0\0"), ...ascii("MM"), 0, 42, 0, 0, 0, 8, ...ascii("GPSLatitude=33.4996N;GPSLongitude=126.5312E")];
  const len = payload.length + 2;
  return new Uint8Array([0xff, 0xe1, len >> 8, len & 0xff, ...payload]);
}
function comSeg(text: string): Uint8Array {
  const p = ascii(text);
  return new Uint8Array([0xff, 0xfe, (p.length + 2) >> 8, (p.length + 2) & 0xff, ...p]);
}
/** insert segments right after SOI */
function inject(jpeg: Uint8Array, ...segs: Uint8Array[]): Uint8Array {
  const parts = [jpeg.subarray(0, 2), ...segs, jpeg.subarray(2)];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
const contains = (hay: Uint8Array, needle: string) => Buffer.from(hay).includes(Buffer.from(needle, "latin1"));

describe("sell photos — accepted types (magic bytes, not the client MIME type)", () => {
  it("accepts JPEG / PNG / WebP / HEIC / HEIF", () => {
    expect(sniffSellPhoto(pad([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffSellPhoto(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("image/png");
    expect(sniffSellPhoto(pad([...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBP")]))).toBe("image/webp");
    expect(sniffSellPhoto(ftyp("heic"))).toBe("image/heic");
    expect(sniffSellPhoto(ftyp("mif1"))).toBe("image/heif");
  });
  it("rejects video, PDF, GIF, AVIF, SVG/HTML and junk", () => {
    expect(sniffSellPhoto(ftyp("isom"))).toBeNull(); // mp4
    expect(sniffSellPhoto(ftyp("qt  "))).toBeNull();
    expect(sniffSellPhoto(ftyp("avif"))).toBeNull();
    expect(sniffSellPhoto(pad(ascii("%PDF-1.7")))).toBeNull();
    expect(sniffSellPhoto(pad(ascii("GIF89a")))).toBeNull();
    expect(sniffSellPhoto(pad(ascii("<svg xmlns=")))).toBeNull();
    expect(sniffSellPhoto(pad(ascii("<!doctype html>")))).toBeNull();
    expect(sniffSellPhoto(new Uint8Array([0xff, 0xd8]))).toBeNull(); // too short
  });
});

describe("sell photos — upload length pre-check and tokens", () => {
  const max = 10 * 1024 * 1024;
  it("requires Content-Length and caps it at the setting + multipart slack", () => {
    expect(() => checkSellUploadLength(null, max)).toThrow(ApiError);
    try {
      checkSellUploadLength(null, max);
    } catch (e) {
      expect((e as ApiError).status).toBe(411);
    }
    expect(() => checkSellUploadLength(max + SELL_PHOTO.MULTIPART_SLACK_BYTES, max)).not.toThrow();
    try {
      checkSellUploadLength(max + SELL_PHOTO.MULTIPART_SLACK_BYTES + 1, max);
      expect.unreachable();
    } catch (e) {
      expect((e as ApiError).code).toBe("FILE_TOO_LARGE");
      expect((e as ApiError).status).toBe(413);
    }
  });
  it("token format and stored hash", () => {
    const t = "A".repeat(43);
    expect(isSellToken(t)).toBe(true);
    expect(isSellToken(t + "=")).toBe(false);
    expect(isSellToken("short")).toBe(false);
    expect(isSellToken(null)).toBe(false);
    expect(hashSellToken(t)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashSellToken(t)).not.toContain(t);
  });
  it("token outlives a form session but not the cleanup window", () => {
    expect(SELL_PHOTO.TOKEN_TTL_MS).toBeLessThan(SELL_PHOTO.UNUSED_RETENTION_MS);
    expect(SELL_PHOTO.UNUSED_RETENTION_MS).toBe(24 * 60 * 60_000);
  });
});

describe("sell photos — settings (data, not code) and permissions", () => {
  it("settings exist and are validated", () => {
    expect(SETTING_KEYS).toContain("sellRequest.maxPhotos");
    expect(SETTING_KEYS).toContain("sellRequest.photoMaxBytes");
    expect(parseSettingValue("sellRequest.maxPhotos", 3)).toBe(3);
    expect(parseSettingValue("sellRequest.maxPhotos", 0)).toBe(0);
    expect(() => parseSettingValue("sellRequest.maxPhotos", 2.5)).toThrow(ApiError);
    expect(() => parseSettingValue("sellRequest.maxPhotos", 11)).toThrow(ApiError);
    expect(parseSettingValue("sellRequest.photoMaxBytes", 10485760)).toBe(10 * 1024 * 1024);
    expect(() => parseSettingValue("sellRequest.photoMaxBytes", 0)).toThrow(ApiError);
    expect(() => parseSettingValue("sellRequest.photoMaxBytes", 31 * 1024 * 1024)).toThrow(ApiError);
  });
  it("only ADMIN may view sell photos", () => {
    const roles = Object.keys(ROLE_PERMISSIONS) as (keyof typeof ROLE_PERMISSIONS)[];
    expect(roles.filter((r) => can(r, "inquiry:sell_photos"))).toEqual(["ADMIN"]);
  });
});

describe("JPEG metadata stripping", () => {
  // tiny valid-looking JPEG skeleton: SOI, APP0 JFIF, DQT stub, SOS stub, data, EOI
  const app0 = new Uint8Array([0xff, 0xe0, 0, 16, ...ascii("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const dqt = new Uint8Array([0xff, 0xdb, 0, 4, 0, 0]);
  const sos = new Uint8Array([0xff, 0xda, 0, 4, 0, 0, 0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd9]);
  const base = new Uint8Array([0xff, 0xd8, ...app0, ...dqt, ...sos]);
  it("removes APP1 (EXIF/GPS/XMP), other APPn and COM; keeps JFIF and image data", () => {
    const dirty = inject(base, gpsApp1(), exifOrientationSegment(6), comSeg("Canon EOS serial 123"), new Uint8Array([0xff, 0xed, 0, 6, ...ascii("8BIM")]));
    expect(jpegMetadataMarkers(dirty)).toEqual([0xe1, 0xe1, 0xfe, 0xed]);
    const clean = stripJpegMetadata(dirty)!;
    expect(jpegMetadataMarkers(clean)).toEqual([]);
    expect(contains(clean, "GPS")).toBe(false);
    expect(contains(clean, "Canon")).toBe(false);
    expect(contains(clean, "JFIF")).toBe(true);
    expect(Buffer.from(clean).equals(Buffer.from(base))).toBe(true);
  });
  it("rejects non-JPEG / truncated input", () => {
    expect(stripJpegMetadata(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
    expect(stripJpegMetadata(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x40, 0x00, 1, 2]))).toBeNull();
  });
});

describe("localized business names (stores, travel agencies)", () => {
  it("zh-CN → nameZh; en → nameEn → nameZh; ko / blank → Korean name", () => {
    const a = { name: "드림 여행사", nameZh: "梦想旅行社", nameEn: "Dream Travel" };
    expect(localizedName(a, "zh-CN")).toBe("梦想旅行社");
    expect(localizedName(a, "en")).toBe("Dream Travel");
    expect(localizedName(a, "ko")).toBe("드림 여행사");
    expect(localizedName({ ...a, nameEn: " " }, "en")).toBe("梦想旅行社");
    expect(localizedName({ name: "드림 여행사", nameZh: "", nameEn: "" }, "zh-CN")).toBe("드림 여행사");
    expect(localizedName({ name: "드림 여행사", nameZh: "", nameEn: "" }, "en")).toBe("드림 여행사");
  });
});

const has = (bin: string) => {
  try {
    execFileSync(bin, ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const FF = has("ffmpeg") && has("ffprobe");

(FF ? describe : describe.skip)("sell photo processing recipe (ffmpeg)", () => {
  let dir = "";
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "m15-sellph-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const gen = (out: string, size: string) => execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `testsrc=size=${size}`, "-frames:v", "1", out], { stdio: "ignore" });

  it("JPEG with EXIF/GPS → re-encoded JPEG without any metadata segment, orientation applied", async () => {
    const src = path.join(dir, "src.jpg");
    gen(src, "320x240");
    const dirty = inject(new Uint8Array(await readFile(src)), exifOrientationSegment(6), gpsApp1(), comSeg("device-serial"));
    const input = path.join(dir, "in.jpg");
    await writeFile(input, dirty);
    const work = await mkdtemp(path.join(dir, "w-"));
    const r = await processPhotoFile(input, "image/jpeg", work, { forceReencode: true, jpegOnly: true });
    expect(r.display?.mime).toBe("image/jpeg");
    expect([r.width, r.height]).toEqual([240, 320]); // rotated 90°
    const out = stripJpegMetadata(new Uint8Array(await readFile(r.display!.file)))!;
    expect(jpegMetadataMarkers(out)).toEqual([]);
    expect(contains(out, "GPS")).toBe(false);
    expect(contains(out, "device-serial")).toBe(false);
  });

  it("PNG larger than 2048 px → JPEG ≤ 2048 px", async () => {
    const src = path.join(dir, "big.png");
    gen(src, "2600x1300");
    const work = await mkdtemp(path.join(dir, "w-"));
    const r = await processPhotoFile(src, "image/png", work, { forceReencode: true, jpegOnly: true });
    expect(r.display?.mime).toBe("image/jpeg");
    expect(Math.max(r.width, r.height)).toBeLessThanOrEqual(2048);
    const p = await probeFile(r.display!.file);
    expect(p?.width).toBe(2048);
  });
});
