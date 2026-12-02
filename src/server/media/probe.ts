import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { UPLOAD } from "../config";

export interface ProbeResult {
  durationSec: number | null; // float seconds as reported by ffprobe
  /** DISPLAY size (rotation metadata applied: a portrait phone video recorded as 1920×1080 + rotate 90 → 1080×1920) */
  width: number | null;
  height: number | null;
  /** display rotation in degrees (0, 90, 180, 270), from the display matrix side data or the legacy `rotate` tag */
  rotation: number;
  hasVideo: boolean;
  hasAudio: boolean;
  /** average frame rate of the video stream (null when unknown) */
  fps: number | null;
  videoCodec: string | null;
  pixFmt: string | null;
  audioCodec: string | null;
}

type FfStream = {
  codec_type?: string;
  codec_name?: string;
  pix_fmt?: string;
  width?: number;
  height?: number;
  duration?: string;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  tags?: { rotate?: string };
  side_data_list?: { side_data_type?: string; rotation?: number }[];
  disposition?: { attached_pic?: number };
};

function rate(s: string | undefined): number | null {
  if (!s) return null;
  const [n, d] = s.split("/").map(Number);
  const v = d ? n / d : n;
  return Number.isFinite(v) && v > 0 ? v : null;
}

/** Pure: ffprobe JSON → ProbeResult (exported for tests). */
export function parseProbe(stdout: string): ProbeResult | null {
  const j = JSON.parse(stdout) as { format?: { duration?: string }; streams?: FfStream[] };
  const streams = j.streams ?? [];
  const v = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic) ?? streams.find((s) => s.codec_type === "video");
  const d = Number(j.format?.duration ?? v?.duration);
  const dm = v?.side_data_list?.find((x) => typeof x.rotation === "number")?.rotation;
  const raw = typeof dm === "number" ? dm : Number(v?.tags?.rotate ?? 0);
  const rotation = (((Math.round((Number.isFinite(raw) ? raw : 0) / 90) * 90) % 360) + 360) % 360;
  const swap = rotation === 90 || rotation === 270;
  const w = v?.width ?? null;
  const h = v?.height ?? null;
  return {
    durationSec: Number.isFinite(d) ? d : null,
    width: swap ? h : w,
    height: swap ? w : h,
    rotation,
    hasVideo: !!v,
    hasAudio: streams.some((s) => s.codec_type === "audio"),
    fps: rate(v?.avg_frame_rate) ?? rate(v?.r_frame_rate),
    videoCodec: v?.codec_name ?? null,
    pixFmt: v?.pix_fmt ?? null,
    audioCodec: streams.find((s) => s.codec_type === "audio")?.codec_name ?? null,
  };
}

/** Runs ffprobe on a file. Returns null when ffprobe is unavailable or fails. */
export function probeFile(file: string): Promise<ProbeResult | null> {
  return new Promise((resolve) => {
    execFile(
      /*turbopackIgnore: true*/ process.env.FFPROBE_PATH ?? "ffprobe",
      ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file],
      { timeout: UPLOAD.FFPROBE_TIMEOUT_MS, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return resolve(null);
        try {
          resolve(parseProbe(stdout));
        } catch {
          resolve(null);
        }
      },
    );
  });
}

export async function probeBuffer(buf: Uint8Array, ext: string): Promise<ProbeResult | null> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "m15probe-"));
  const f = path.join(dir, "in." + ext);
  try {
    await writeFile(f, buf);
    return await probeFile(f);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
