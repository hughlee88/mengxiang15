/**
 * ffmpeg recipes for listing media (HANDOFF 2.9, 5장 동영상): file in → files out, no DB / storage here.
 *  - video: H.264 (libx264 -preset veryfast, CRF), AAC (or no audio), ≤ 1280×720 keeping aspect (portrait ≤ 720×1280),
 *    yuv420p, +faststart, rotation applied (ffmpeg autorotate), metadata (GPS, device) stripped, optional trim window;
 *    plus a JPEG poster. A source that already matches the profile is stream-copied instead when re-encoding would
 *    make it larger.
 *  - photo: long side ≤ 2048 (JPEG/WebP re-encoded, PNG stays PNG, HEIC → JPEG), EXIF orientation applied; 480 px thumb.
 */
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { MEDIA_PROCESS } from "../config";
import { jpegOrientation, orientationFilters, orientationSwaps, type Orientation } from "./exif";
import { ffmpegBin, MediaProcessError, runTool, ToolMissingError } from "./ffmpeg";
import { probeFile, type ProbeResult } from "./probe";

const V = MEDIA_PROCESS.VIDEO;
const P = MEDIA_PROCESS.PHOTO;

// ───────────── video ─────────────

export interface TrimRequest {
  /** trimming of an over-long clip was accepted (upload allowTrim / raw promotion) */
  allowed: boolean;
  /** start of the kept window in seconds (default 0) */
  startSec?: number;
}

export interface VideoPlan {
  /** input seek (seconds, 0 = from the start) */
  startSec: number;
  /** output duration limit (null = whole clip) */
  durationSec: number | null;
  trimmed: boolean;
}

/**
 * Decides the trim window. Clip ≤ maxSeconds → whole clip. Longer + trimming allowed → maxSeconds starting at
 * startSec (clamped so the window stays inside the clip). Longer + not allowed → permanent VIDEO_TOO_LONG.
 */
export function planVideo(durationSec: number | null, maxSeconds: number, trim: TrimRequest): VideoPlan {
  if (durationSec === null || durationSec <= maxSeconds) return { startSec: 0, durationSec: null, trimmed: false };
  if (!trim.allowed)
    throw new MediaProcessError("VIDEO_TOO_LONG", `video is ${durationSec.toFixed(1)} s, limit ${maxSeconds} s and trimming was not accepted`, true);
  const want = Number.isFinite(trim.startSec) && (trim.startSec ?? 0) > 0 ? (trim.startSec as number) : 0;
  const startSec = Math.max(0, Math.min(want, Math.floor((durationSec - maxSeconds) * 1000) / 1000));
  return { startSec, durationSec: maxSeconds, trimmed: true };
}

/** scale so long side ≤ MAX_LONG and short side ≤ MAX_SHORT (never upscale), even dimensions */
export function videoScaleFilter(maxLong: number = V.MAX_LONG, maxShort: number = V.MAX_SHORT): string {
  return (
    `scale=w='if(gte(iw,ih),min(${maxLong},iw),min(${maxShort},iw))':h='if(gte(iw,ih),min(${maxShort},ih),min(${maxLong},ih))'` +
    `:force_original_aspect_ratio=decrease:force_divisible_by=2`
  );
}

export function videoArgs(input: string, output: string, plan: VideoPlan, probe: Pick<ProbeResult, "hasAudio" | "fps">): string[] {
  const vf = [videoScaleFilter()];
  if (probe.fps !== null && probe.fps > V.MAX_FPS + 0.5) vf.push(`fps=${V.MAX_FPS}`);
  vf.push("format=yuv420p");
  return [
    "-v", "error", "-y", "-nostdin",
    ...(plan.startSec > 0 ? ["-ss", plan.startSec.toFixed(3)] : []),
    "-i", input,
    ...(plan.durationSec !== null ? ["-t", String(plan.durationSec)] : []),
    "-map", "0:v:0",
    ...(probe.hasAudio ? ["-map", "0:a:0"] : []),
    "-vf", vf.join(","),
    "-c:v", V.CODEC, "-preset", V.PRESET, "-crf", String(V.CRF), "-maxrate", V.MAXRATE, "-bufsize", V.BUFSIZE, "-profile:v", V.PROFILE, "-pix_fmt", "yuv420p",
    ...(probe.hasAudio ? ["-c:a", "aac", "-b:a", V.AUDIO_BITRATE, "-ac", String(V.AUDIO_CHANNELS)] : ["-an"]),
    "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1",
    "-movflags", "+faststart",
    output,
  ];
}

/**
 * Source already matches the output profile (H.264 yuv420p within bounds, ≤ fps cap, no rotation, AAC or no audio)
 * and needs no trim → a stream-copy remux (+faststart, metadata stripped) is an acceptable output.
 */
export function isCompliantSource(p: ProbeResult, plan: VideoPlan): boolean {
  if (plan.trimmed || p.videoCodec !== "h264" || p.pixFmt !== "yuv420p" || p.rotation !== 0 || !p.width || !p.height) return false;
  if (Math.max(p.width, p.height) > V.MAX_LONG || Math.min(p.width, p.height) > V.MAX_SHORT) return false;
  if (p.fps === null || p.fps > V.MAX_FPS + 0.5) return false;
  return !p.hasAudio || p.audioCodec === "aac";
}

export function remuxArgs(input: string, output: string, hasAudio: boolean): string[] {
  return [
    "-v", "error", "-y", "-nostdin", "-i", input, "-map", "0:v:0", ...(hasAudio ? ["-map", "0:a:0"] : []),
    "-c", "copy", "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1", "-movflags", "+faststart", output,
  ];
}

export function posterArgs(input: string, output: string, atSec: number): string[] {
  return [
    "-v", "error", "-y", "-nostdin",
    ...(atSec > 0 ? ["-ss", String(atSec)] : []),
    "-i", input, "-frames:v", "1",
    "-vf", `scale='min(${V.POSTER_MAX_WIDTH},iw)':-2`,
    "-q:v", String(V.POSTER_QSCALE), "-update", "1",
    output,
  ];
}

export interface VideoResult {
  file: string;
  poster: string;
  sizeBytes: number;
  width: number;
  height: number;
  durationSec: number;
  plan: VideoPlan;
  source: ProbeResult;
  /** "remux" = compliant source kept (stream copy) because re-encoding made it larger */
  mode: "transcode" | "remux";
  ms: number;
}

/** Probe → plan → transcode → poster → verify. Throws MediaProcessError / ToolMissingError. */
export async function transcodeVideo(input: string, workDir: string, opts: { maxSeconds: number; trim: TrimRequest }): Promise<VideoResult> {
  const t0 = Date.now();
  const source = await probeOrThrow(input);
  if (!source.hasVideo) throw new MediaProcessError("PROBE_FAILED", "no video stream", true);
  const plan = planVideo(source.durationSec, opts.maxSeconds, opts.trim);
  const file = path.join(workDir, "out.mp4");
  await runTool(ffmpegBin(), videoArgs(input, file, plan, source), { timeoutMs: V.TIMEOUT_MS, tool: "ffmpeg" });
  const out = await probeFile(file);
  if (!out?.hasVideo || !out.width || !out.height || out.durationSec === null)
    throw new MediaProcessError("OUTPUT_INVALID", "transcoded file has no readable video stream");
  const long = Math.max(out.width, out.height);
  const short = Math.min(out.width, out.height);
  if (long > V.MAX_LONG || short > V.MAX_SHORT) throw new MediaProcessError("OUTPUT_INVALID", `output ${out.width}x${out.height} exceeds bounds`);
  if (out.durationSec > opts.maxSeconds + 0.5) throw new MediaProcessError("OUTPUT_INVALID", `output is ${out.durationSec.toFixed(2)} s (limit ${opts.maxSeconds})`);
  let result = { file, sizeBytes: (await stat(file)).size, width: out.width, height: out.height, durationSec: out.durationSec, mode: "transcode" as "transcode" | "remux" };
  // an already small, compliant clip can grow when re-encoded at CRF — keep the source stream then (bandwidth matters)
  if (result.sizeBytes >= (await stat(input)).size && isCompliantSource(source, plan)) {
    const remux = path.join(workDir, "remux.mp4");
    try {
      await runTool(ffmpegBin(), remuxArgs(input, remux, source.hasAudio), { timeoutMs: V.TIMEOUT_MS, tool: "ffmpeg" });
      const rp = await probeFile(remux);
      const size = (await stat(remux)).size;
      if (rp?.hasVideo && rp.width && rp.height && rp.durationSec !== null && size < result.sizeBytes)
        result = { file: remux, sizeBytes: size, width: rp.width, height: rp.height, durationSec: rp.durationSec, mode: "remux" };
    } catch (e) {
      if (e instanceof ToolMissingError) throw e;
      // keep the transcoded file
    }
  }
  const poster = path.join(workDir, "poster.jpg");
  const at = result.durationSec >= V.POSTER_AT_SEC * 2 ? V.POSTER_AT_SEC : 0;
  await runTool(ffmpegBin(), posterArgs(result.file, poster, at), { timeoutMs: P.TIMEOUT_MS, tool: "ffmpeg" });
  return { ...result, poster, plan, source, ms: Date.now() - t0 };
}

async function probeOrThrow(input: string): Promise<ProbeResult> {
  const p = await probeFile(input);
  if (!p) {
    // distinguish "ffprobe missing" from "unreadable file"
    try {
      await runTool(process.env.FFPROBE_PATH ?? "ffprobe", ["-version"], { timeoutMs: 10_000, tool: "ffprobe" });
    } catch (e) {
      if (e instanceof ToolMissingError) throw e;
    }
    throw new MediaProcessError("PROBE_FAILED", "ffprobe could not read the file");
  }
  return p;
}

// ───────────── photo ─────────────

export type PhotoMime = "image/jpeg" | "image/png" | "image/webp" | "image/heic" | "image/heif";
export const WEB_PHOTO_MIMES: readonly string[] = ["image/jpeg", "image/png", "image/webp"];

export interface PhotoResult {
  /** re-encoded display image (null = the original is served as-is: web format and within MAX_LONG) */
  display: { file: string; mime: "image/jpeg" | "image/png" | "image/webp"; ext: "jpg" | "png" | "webp"; sizeBytes: number } | null;
  /** JPEG thumbnail ≤ THUMB_MAX_WIDTH wide */
  thumb: string;
  /** displayed size of what is served (display file, else original after orientation) */
  width: number;
  height: number;
  orientation: Orientation;
}

/** photo scale filter: long side ≤ max (never upscale) */
export const photoScaleFilter = (max: number = P.MAX_LONG) => `scale=w='min(${max},iw)':h='min(${max},ih)':force_original_aspect_ratio=decrease`;

function encodeArgs(mime: "image/jpeg" | "image/png" | "image/webp"): string[] {
  if (mime === "image/webp") return ["-c:v", "libwebp", "-quality", String(P.WEBP_QUALITY)];
  if (mime === "image/png") return ["-c:v", "png"];
  return ["-c:v", "mjpeg", "-q:v", String(P.JPEG_QSCALE)];
}

export function photoArgs(input: string, output: string, filters: string[], encode: string[], noAutorotate: boolean): string[] {
  return ["-v", "error", "-y", "-nostdin", ...(noAutorotate ? ["-noautorotate"] : []), "-i", input, "-frames:v", "1", ...(filters.length ? ["-vf", filters.join(",")] : []), ...encode, "-map_metadata", "-1", "-update", "1", output];
}

/** HEIC/HEIF → JPEG via libheif's heif-convert (Debian: libheif-examples) when ffmpeg cannot decode HEIF (ffmpeg < 7.1). */
async function heifToJpeg(input: string, workDir: string): Promise<string> {
  const out = path.join(workDir, "heif.jpg");
  await runTool(process.env.HEIF_CONVERT_PATH ?? "heif-convert", ["-q", "95", input, out], { timeoutMs: P.TIMEOUT_MS, tool: "heif-convert" });
  return out;
}

/**
 * Downscale / convert / thumbnail one photo. `mime` is the sniffed type; `forceReencode` re-encodes even a small web
 * photo (e.g. a raw original over the photo byte limit); `jpegOnly` makes the display file JPEG whatever the source
 * (with forceReencode: every upload is re-encoded and its metadata dropped). Throws MediaProcessError (DECODE_FAILED when
 * no installed tool can read it) or ToolMissingError (ffmpeg missing).
 */
export async function processPhotoFile(input: string, mime: string, workDir: string, opts: { forceReencode?: boolean; jpegOnly?: boolean } = {}): Promise<PhotoResult> {
  const isHeif = mime === "image/heic" || mime === "image/heif";
  let src = input;
  let probe = await probeFile(src);
  let orientation: Orientation = 1;
  let noAutorotate = true;
  if (isHeif) {
    // ffmpeg ≥ 7.1 reads HEIF stills (and applies irot via autorotate); older builds → heif-convert
    noAutorotate = false;
    if (!probe?.width) {
      try {
        src = await heifToJpeg(input, workDir);
      } catch (e) {
        if (e instanceof ToolMissingError) throw new MediaProcessError("DECODE_FAILED", "HEIC: ffmpeg cannot decode HEIF and heif-convert is not installed", true);
        throw new MediaProcessError("DECODE_FAILED", `HEIC conversion failed: ${(e as Error).message}`, true);
      }
      probe = await probeFile(src);
      // libheif already applied the HEIF transforms; its EXIF copy is ignored (noautorotate + no EXIF read)
      noAutorotate = true;
    }
  } else if (mime === "image/jpeg") {
    orientation = jpegOrientation(new Uint8Array(await readFile(input)));
  }
  if (!probe?.width || !probe.height) throw new MediaProcessError("DECODE_FAILED", "image could not be read", true);
  const swap = orientationSwaps(orientation);
  const w0 = swap ? probe.height : probe.width;
  const h0 = swap ? probe.width : probe.height;
  const orient = orientationFilters(orientation);

  const isWeb = WEB_PHOTO_MIMES.includes(mime);
  // Always re-encode: serving the original as-is would publish its EXIF (GPS, device) — QA W3 privacy finding.
  // (`isWeb` / `forceReencode` kept for the output-format choice below.)
  void isWeb;
  const needsDisplay = true;
  let display: PhotoResult["display"] = null;
  let width = w0;
  let height = h0;
  if (needsDisplay) {
    const outMime = opts.jpegOnly ? "image/jpeg" : mime === "image/webp" ? "image/webp" : mime === "image/png" ? "image/png" : "image/jpeg";
    const ext = outMime === "image/webp" ? "webp" : outMime === "image/png" ? "png" : "jpg";
    const file = path.join(workDir, `display.${ext}`);
    await runTool(ffmpegBin(), photoArgs(src, file, [...orient, photoScaleFilter()], encodeArgs(outMime), noAutorotate), { timeoutMs: P.TIMEOUT_MS, tool: "ffmpeg" });
    const dp = await probeFile(file);
    if (!dp?.width || !dp.height) throw new MediaProcessError("OUTPUT_INVALID", "downscaled photo is unreadable");
    width = dp.width;
    height = dp.height;
    display = { file, mime: outMime, ext, sizeBytes: (await stat(file)).size };
  }
  const thumb = path.join(workDir, "thumb.jpg");
  const thumbSrc = display?.file ?? src;
  const thumbFilters = [...(display ? [] : orient), `scale='min(${P.THUMB_MAX_WIDTH},iw)':-2`];
  await runTool(ffmpegBin(), photoArgs(thumbSrc, thumb, thumbFilters, ["-c:v", "mjpeg", "-q:v", String(P.THUMB_QSCALE)], display ? true : noAutorotate), {
    timeoutMs: P.TIMEOUT_MS,
    tool: "ffmpeg",
  });
  return { display, thumb, width, height, orientation };
}
