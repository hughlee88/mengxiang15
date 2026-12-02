/**
 * W3 media processing: ffmpeg recipes on tiny generated files (testsrc / sine) + pure helpers.
 * Needs ffmpeg/ffprobe on PATH (production image has them); skipped otherwise.
 */
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MEDIA_PROCESS } from "@/server/config";
import { exifOrientationSegment, jpegOrientation, orientationFilters } from "@/server/media/exif";
import { MediaProcessError } from "@/server/media/ffmpeg";
import { mediaFileKeys } from "@/server/media/keys";
import { parseProbe, probeFile } from "@/server/media/probe";
import { isPublicMedia } from "@/server/media/rules";
import { isCompliantSource, planVideo, processPhotoFile, transcodeVideo, videoArgs } from "@/server/media/transcode";

const has = (bin: string) => {
  try {
    execFileSync(bin, ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const FF = has("ffmpeg") && has("ffprobe");
const dff = FF ? describe : describe.skip;

/** generate a test file with ffmpeg (lavfi sources) */
function gen(out: string, args: string[]) {
  execFileSync("ffmpeg", ["-v", "error", "-y", ...args, out], { stdio: ["ignore", "ignore", "pipe"] });
  return out;
}
const testsrcVideo = (out: string, o: { size: string; sec: number; rate?: number; audio?: boolean }) =>
  gen(out, [
    "-f", "lavfi", "-i", `testsrc=size=${o.size}:rate=${o.rate ?? 15}:duration=${o.sec}`,
    ...(o.audio ? ["-f", "lavfi", "-i", `sine=frequency=440:duration=${o.sec}`, "-shortest", "-c:a", "aac"] : []),
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
  ]);

/** top-level MP4 atoms in order (faststart → moov before mdat) */
async function atoms(file: string): Promise<string[]> {
  const b = await readFile(file);
  const out: string[] = [];
  let i = 0;
  while (i + 8 <= b.length) {
    let size = b.readUInt32BE(i);
    const type = b.toString("latin1", i + 4, i + 8);
    if (size === 1) size = Number(b.readBigUInt64BE(i + 8));
    out.push(type);
    if (size < 8) break;
    i += size;
  }
  return out;
}

describe("media helpers (pure)", () => {
  it("planVideo: short clip untouched; long + allowed → maxSeconds window (start clamped); long + not allowed → permanent VIDEO_TOO_LONG", () => {
    expect(planVideo(39.9, 40, { allowed: false })).toEqual({ startSec: 0, durationSec: null, trimmed: false });
    expect(planVideo(null, 40, { allowed: false })).toEqual({ startSec: 0, durationSec: null, trimmed: false });
    expect(planVideo(45, 40, { allowed: true })).toEqual({ startSec: 0, durationSec: 40, trimmed: true });
    expect(planVideo(45, 40, { allowed: true, startSec: 3 })).toEqual({ startSec: 3, durationSec: 40, trimmed: true });
    expect(planVideo(45, 40, { allowed: true, startSec: 30 })).toEqual({ startSec: 5, durationSec: 40, trimmed: true }); // clamped to clip
    let err: unknown;
    try {
      planVideo(45, 40, { allowed: false });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(MediaProcessError);
    expect((err as MediaProcessError).code).toBe("VIDEO_TOO_LONG");
    expect((err as MediaProcessError).permanent).toBe(true);
  });

  it("videoArgs: libx264 veryfast + CRF from config, yuv420p, faststart, metadata stripped, -an without audio, fps cap", () => {
    const a = videoArgs("in.mov", "out.mp4", { startSec: 2.5, durationSec: 40, trimmed: true }, { hasAudio: false, fps: 60 });
    const s = a.join(" ");
    expect(s).toContain(`-c:v libx264 -preset veryfast -crf ${MEDIA_PROCESS.VIDEO.CRF}`);
    expect(s).toContain("-pix_fmt yuv420p");
    expect(s).toContain("-movflags +faststart");
    expect(s).toContain("-map_metadata -1");
    expect(s).toContain("-ss 2.500 -i in.mov -t 40");
    expect(a).toContain("-an");
    expect(a[a.indexOf("-vf") + 1]).toContain("fps=30");
    const b = videoArgs("in.mp4", "out.mp4", { startSec: 0, durationSec: null, trimmed: false }, { hasAudio: true, fps: 29.97 });
    expect(b).not.toContain("-ss");
    expect(b).not.toContain("-t");
    expect(b.join(" ")).toContain("-c:a aac");
    expect(b[b.indexOf("-vf") + 1]).not.toContain("fps=");
  });

  it("parseProbe: display size honours rotation (display matrix and legacy rotate tag)", () => {
    const j = (extra: object) => JSON.stringify({ format: { duration: "3.0" }, streams: [{ codec_type: "video", codec_name: "h264", width: 1920, height: 1080, avg_frame_rate: "30/1", ...extra }] });
    expect(parseProbe(j({}))).toMatchObject({ width: 1920, height: 1080, rotation: 0, hasAudio: false, fps: 30, durationSec: 3 });
    expect(parseProbe(j({ side_data_list: [{ side_data_type: "Display Matrix", rotation: -90 }] }))).toMatchObject({ width: 1080, height: 1920, rotation: 270 });
    expect(parseProbe(j({ tags: { rotate: "180" } }))).toMatchObject({ width: 1920, height: 1080, rotation: 180 });
  });

  it("EXIF orientation: parsed from APP1, absent → 1, filters per orientation", () => {
    const jpeg = (seg: Uint8Array) => new Uint8Array([0xff, 0xd8, ...seg, 0xff, 0xda, 0, 2]);
    for (const o of [1, 3, 6, 8] as const) expect(jpegOrientation(jpeg(exifOrientationSegment(o)))).toBe(o);
    expect(jpegOrientation(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xda]))).toBe(1);
    expect(jpegOrientation(new Uint8Array([0x89, 0x50]))).toBe(1);
    expect(orientationFilters(6)).toEqual(["transpose=1"]);
    expect(orientationFilters(8)).toEqual(["transpose=2"]);
    expect(orientationFilters(1)).toEqual([]);
  });

  it("isPublicMedia: videos only when ready; photos unless failed/flagged", () => {
    expect(isPublicMedia({ kind: "video", processStatus: "uploaded", flag: null })).toBe(false);
    expect(isPublicMedia({ kind: "video", processStatus: "processing", flag: null })).toBe(false);
    expect(isPublicMedia({ kind: "video", processStatus: "ready", flag: null })).toBe(true);
    expect(isPublicMedia({ kind: "video", processStatus: "ready", flag: "needs_trim" })).toBe(false);
    expect(isPublicMedia({ kind: "photo", processStatus: "uploaded", flag: null })).toBe(true);
    expect(isPublicMedia({ kind: "photo", processStatus: "failed", flag: null })).toBe(false);
    expect(isPublicMedia({ kind: "photo", processStatus: "failed", flag: "failed:DECODE_FAILED" })).toBe(false);
  });

  it("mediaFileKeys: served file + thumb + kept original; raw originals are never included", () => {
    const base = { id: "m1", listingId: "L1", ownerType: "LISTING" as const, ownerId: "L1" };
    const k = mediaFileKeys({ ...base, storageKey: "listings/L1/m1-ab.mp4", thumbKey: "listings/L1/m1-ab.jpg" });
    expect(k).toContain("listings/L1/m1-ab.mp4");
    expect(k).toContain("listings/L1/m1-ab.jpg");
    expect(k).toContain("listings/L1/m1.mov");
    expect(mediaFileKeys({ ...base, storageKey: "raw/L1/raw1.mov", thumbKey: null }).some((x) => x.startsWith("raw/"))).toBe(false);
  });
});

dff("media processing with ffmpeg", () => {
  let dir = "";
  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "m15-tx-test-"));
  });
  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });
  const sub = async (name: string) => mkdtemp(path.join(dir, name + "-"));

  it("3 s 1920×1080 + audio → 1280×720 H.264/AAC yuv420p, faststart, poster ≤ 720 px", async () => {
    const w = await sub("hd");
    const src = testsrcVideo(path.join(w, "src.mp4"), { size: "1920x1080", sec: 3, audio: true });
    const r = await transcodeVideo(src, w, { maxSeconds: 40, trim: { allowed: false } });
    expect(r).toMatchObject({ width: 1280, height: 720, plan: { trimmed: false }, mode: "transcode" });
    expect(r.durationSec).toBeGreaterThan(2.8);
    expect(r.durationSec).toBeLessThan(3.3);
    const out = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", r.file]).toString()) as { streams: { codec_type: string; codec_name: string; pix_fmt?: string }[] };
    expect(out.streams.find((s) => s.codec_type === "video")).toMatchObject({ codec_name: "h264", pix_fmt: "yuv420p" });
    expect(out.streams.find((s) => s.codec_type === "audio")).toMatchObject({ codec_name: "aac" });
    const order = await atoms(r.file);
    expect(order.indexOf("moov")).toBeLessThan(order.indexOf("mdat"));
    const poster = await probeFile(r.poster);
    expect(poster?.width).toBeLessThanOrEqual(MEDIA_PROCESS.VIDEO.POSTER_MAX_WIDTH);
    expect((await stat(r.poster)).size).toBeGreaterThan(1000);
  }, 20_000);

  it("45 s clip: trimming accepted → output ≤ maxSeconds (from trimStart); not accepted → VIDEO_TOO_LONG", async () => {
    const w = await sub("long");
    const src = testsrcVideo(path.join(w, "src.mp4"), { size: "320x240", sec: 45, rate: 10 });
    const r = await transcodeVideo(src, w, { maxSeconds: 40, trim: { allowed: true, startSec: 2 } });
    expect(r.plan).toEqual({ startSec: 2, durationSec: 40, trimmed: true });
    expect(r.durationSec).toBeLessThanOrEqual(40.1);
    expect(r.durationSec).toBeGreaterThan(39);
    expect(r).toMatchObject({ width: 320, height: 240 }); // never upscaled
    const out = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", r.file]).toString()) as { streams: { codec_type: string }[] };
    expect(out.streams.some((s) => s.codec_type === "audio")).toBe(false); // source without audio → -an
    await expect(transcodeVideo(src, await sub("long2"), { maxSeconds: 40, trim: { allowed: false } })).rejects.toMatchObject({ code: "VIDEO_TOO_LONG", permanent: true });
  }, 30_000);

  it("rotation metadata (portrait phone clip stored 1920×1080 + rotate 90) → 720×1280 without rotation", async () => {
    const w = await sub("rot");
    const land = testsrcVideo(path.join(w, "land.mp4"), { size: "1920x1080", sec: 2 });
    const rot = gen(path.join(w, "rot.mp4"), ["-display_rotation", "90", "-i", land, "-c", "copy"]);
    const p = await probeFile(rot);
    expect(p).toMatchObject({ rotation: 90, width: 1080, height: 1920 });
    const r = await transcodeVideo(rot, w, { maxSeconds: 40, trim: { allowed: false } });
    expect(r).toMatchObject({ width: 720, height: 1280 });
    expect((await probeFile(r.file))?.rotation).toBe(0);
    const poster = await probeFile(r.poster);
    expect(poster!.height!).toBeGreaterThan(poster!.width!); // poster is portrait too
  }, 20_000);

  it("compliant, heavily compressed source that would grow when re-encoded → stream copy (remux), metadata stripped", async () => {
    const w = await sub("remux");
    const src = gen(path.join(w, "src.mp4"), [
      "-f", "lavfi", "-i", "testsrc=size=720x900:rate=25:duration=3", "-c:v", "libx264", "-preset", "veryslow", "-crf", "45", "-pix_fmt", "yuv420p",
      "-metadata", "location=+33.4890+126.4983/",
    ]);
    const p = (await probeFile(src))!;
    const noTrim = { startSec: 0, durationSec: null, trimmed: false };
    expect(isCompliantSource(p, noTrim)).toBe(true);
    expect(isCompliantSource(p, { startSec: 0, durationSec: 40, trimmed: true })).toBe(false);
    expect(isCompliantSource({ ...p, rotation: 90 }, noTrim)).toBe(false);
    expect(isCompliantSource({ ...p, width: 1920, height: 1080 }, noTrim)).toBe(false);
    const r = await transcodeVideo(src, w, { maxSeconds: 40, trim: { allowed: false } });
    expect(r.mode).toBe("remux");
    expect(r.sizeBytes).toBeLessThanOrEqual((await stat(src)).size + 2048);
    expect(r).toMatchObject({ width: 720, height: 900 });
    const order = await atoms(r.file);
    expect(order.indexOf("moov")).toBeLessThan(order.indexOf("mdat"));
    expect(execFileSync("ffprobe", ["-v", "error", "-show_format", r.file]).toString()).not.toContain("33.4890");
  }, 15_000);

  it("60 fps source is capped at 30 fps", async () => {
    const w = await sub("fps");
    const src = testsrcVideo(path.join(w, "src.mp4"), { size: "640x360", sec: 1, rate: 60 });
    const r = await transcodeVideo(src, w, { maxSeconds: 40, trim: { allowed: false } });
    expect((await probeFile(r.file))?.fps).toBeLessThanOrEqual(30.01);
  }, 15_000);

  it("unreadable file → PROBE_FAILED (retryable)", async () => {
    const w = await sub("bad");
    const f = path.join(w, "bad.mp4");
    await writeFile(f, new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, ...new Array(500).fill(0x41)]));
    await expect(transcodeVideo(f, w, { maxSeconds: 40, trim: { allowed: false } })).rejects.toMatchObject({ code: "PROBE_FAILED" });
  });

  it("photo 3000×2000 JPEG → 1280×853 JPEG + 480 px thumb; small photo served as-is (thumb only)", async () => {
    const w = await sub("photo");
    const big = gen(path.join(w, "big.jpg"), ["-f", "lavfi", "-i", "testsrc=size=3000x2000", "-frames:v", "1"]);
    const r = await processPhotoFile(big, "image/jpeg", w);
    expect(r.display).toMatchObject({ mime: "image/jpeg", ext: "jpg" });
    expect(r).toMatchObject({ width: 1280, height: 853 });
    expect((await probeFile(r.thumb))?.width).toBe(MEDIA_PROCESS.PHOTO.THUMB_MAX_WIDTH);
    expect(r.display!.sizeBytes).toBeLessThan((await stat(big)).size * 2);
    const w2 = await sub("small");
    const small = gen(path.join(w2, "small.jpg"), ["-f", "lavfi", "-i", "testsrc=size=1200x800", "-frames:v", "1"]);
    const s = await processPhotoFile(small, "image/jpeg", w2);
    // small photos are re-encoded too (never served as-is: the original may carry EXIF GPS)
    expect(s.display).toMatchObject({ mime: "image/jpeg" });
    expect(s).toMatchObject({ width: 1200, height: 800 });
    expect((await probeFile(s.thumb))?.width).toBe(480);
  }, 15_000);

  it("EXIF orientation 6 (stored landscape, shown portrait) → output portrait, thumb portrait", async () => {
    const w = await sub("exif");
    const plain = await readFile(gen(path.join(w, "p.jpg"), ["-f", "lavfi", "-i", "testsrc=size=3000x2000", "-frames:v", "1"]));
    const withExif = new Uint8Array(plain.length + 64);
    const seg = exifOrientationSegment(6);
    withExif.set(plain.subarray(0, 2));
    withExif.set(seg, 2);
    withExif.set(plain.subarray(2), 2 + seg.length);
    const f = path.join(w, "rot.jpg");
    await writeFile(f, withExif.subarray(0, plain.length + seg.length));
    const r = await processPhotoFile(f, "image/jpeg", w);
    expect(r.orientation).toBe(6);
    expect(r).toMatchObject({ width: 853, height: 1280 });
    const t = await probeFile(r.thumb);
    expect(t!.height!).toBeGreaterThan(t!.width!);
    // small rotated photo: re-encoded upright (EXIF removed), thumb rotated too
    const small = await readFile(gen(path.join(w, "s.jpg"), ["-f", "lavfi", "-i", "testsrc=size=800x600", "-frames:v", "1"]));
    const sf = path.join(w, "srot.jpg");
    await writeFile(sf, Buffer.concat([small.subarray(0, 2), seg, small.subarray(2)]));
    const s = await processPhotoFile(sf, "image/jpeg", await sub("exif2"));
    expect(s.display).not.toBeNull();
    // the served copy carries no EXIF at all (APP1 "Exif" segment absent)
    expect(Buffer.from(await readFile(s.display!.file)).includes(Buffer.from("Exif\0\0"))).toBe(false);
    expect(s).toMatchObject({ width: 600, height: 800 });
    const st = await probeFile(s.thumb);
    expect(st!.height!).toBeGreaterThan(st!.width!);
  }, 15_000);

  it("large PNG stays PNG, large WebP stays WebP; forceReencode re-encodes a small photo", async () => {
    const w = await sub("fmt");
    const png = gen(path.join(w, "a.png"), ["-f", "lavfi", "-i", "testsrc=size=2600x1000", "-frames:v", "1"]);
    expect((await processPhotoFile(png, "image/png", await sub("png"))).display).toMatchObject({ mime: "image/png" });
    const webp = gen(path.join(w, "a.webp"), ["-f", "lavfi", "-i", "testsrc=size=2600x1000", "-frames:v", "1", "-c:v", "libwebp"]);
    const r = await processPhotoFile(webp, "image/webp", await sub("webp"));
    expect(r.display).toMatchObject({ mime: "image/webp" });
    expect(r).toMatchObject({ width: 1280 });
    const small = gen(path.join(w, "s.jpg"), ["-f", "lavfi", "-i", "testsrc=size=640x480", "-frames:v", "1"]);
    expect((await processPhotoFile(small, "image/jpeg", await sub("force"), { forceReencode: true })).display).toMatchObject({ mime: "image/jpeg" });
  }, 15_000);

  it("garbage photo → DECODE_FAILED (permanent)", async () => {
    const w = await sub("garbage");
    const f = path.join(w, "x.jpg");
    await writeFile(f, new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(300).fill(0x41)]));
    await expect(processPhotoFile(f, "image/jpeg", w)).rejects.toMatchObject({ code: "DECODE_FAILED", permanent: true });
  });

  // HEIC: ffmpeg 6.1 (dev) / 5.1 (Debian bookworm image) cannot decode HEIF stills and cannot encode a HEIC test file;
  // the pipeline falls back to libheif's heif-convert. Runs only where heif-enc + heif-convert exist.
  const heif = has("heif-enc") && has("heif-convert") ? it : it.skip;
  heif("HEIC → JPEG ≤ 1280 px (via ffmpeg ≥ 7.1 or heif-convert)", async () => {
    const w = await sub("heic");
    const png = gen(path.join(w, "a.png"), ["-f", "lavfi", "-i", "testsrc=size=3000x2000", "-frames:v", "1"]);
    const heic = path.join(w, "a.heic");
    execFileSync("heif-enc", ["-q", "60", "-o", heic, png]);
    const r = await processPhotoFile(heic, "image/heic", w);
    expect(r.display).toMatchObject({ mime: "image/jpeg", ext: "jpg" });
    expect(Math.max(r.width, r.height)).toBe(1280);
  }, 20_000);
});
